use crate::security;
use log::{info, warn};
use std::collections::HashMap;
use std::sync::LazyLock;
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio::net::TcpListener;
use urlencoding::decode;

/// Sonora-port P4a: ONE pooled client for the whole proxy (keep-alive +
/// connection reuse). Previously a brand-new `reqwest::Client` was built per
/// request, throwing away the pool on every range fetch — the dominant
/// playback-start cost after resolution. Per-request User-Agent is now sent
/// as a request header instead of a client builder option.
static PROXY_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        // No total `.timeout()`: this client streams multi-minute audio bodies.
        // Connect + first-byte budgets are enforced per-request via tokio timeouts below.
        .connect_timeout(std::time::Duration::from_secs(8))
        .pool_max_idle_per_host(8)
        .pool_idle_timeout(std::time::Duration::from_secs(90))
        .tcp_nodelay(true)
        .build()
        .unwrap_or_default()
});

/// The yt-dlp-provided headers we forward to the upstream for media.
const FORWARDED_HEADERS: [&str; 9] = [
    "user-agent",
    "referer",
    "origin",
    "accept",
    "x-visitor-id",
    "x-goog-visitor-id",
    "x-youtube-client-name",
    "x-youtube-client-version",
    "sec-ch-ua",
];

pub struct StreamProxy;

impl StreamProxy {
    pub async fn start_proxy_server() -> u16 {
        let listener = match TcpListener::bind("127.0.0.1:28192").await {
            Ok(l) => l,
            // If port 28192 is taken, let the OS pick a free one.
            Err(_) => match TcpListener::bind("127.0.0.1:0").await {
                Ok(l) => l,
                Err(e) => {
                    // Never abort the app over this (panic = "abort"): proxied
                    // playback fails and is reported per track instead.
                    log::error!("[StreamProxy] cannot bind a local port: {e}");
                    return 0;
                }
            },
        };

        let port = listener
            .local_addr()
            .map(|addr| addr.port())
            .unwrap_or(28192);
        println!("[StreamProxy] Listening on http://127.0.0.1:{}", port);

        tokio::spawn(async move {
            loop {
                if let Ok((mut socket, _)) = listener.accept().await {
                    tokio::spawn(async move {
                        let mut buf = Vec::with_capacity(8192);
                        let mut temp = [0u8; 1024];

                        // Read until full HTTP headers (\r\n\r\n) are received
                        loop {
                            let n = match socket.read(&mut temp).await {
                                Ok(n) if n > 0 => n,
                                _ => break,
                            };
                            buf.extend_from_slice(&temp[..n]);
                            if buf.windows(4).any(|w| w == b"\r\n\r\n") || buf.len() >= 16384 {
                                break;
                            }
                        }

                        if buf.is_empty() {
                            return;
                        }

                        let req_str = String::from_utf8_lossy(&buf);
                        let first_line = req_str.lines().next().unwrap_or("");

                        // Parse GET /proxy?url=... HTTP/1.1
                        let parts: Vec<&str> = first_line.split_whitespace().collect();
                        if parts.len() < 2 {
                            let _ = socket.write_all(b"HTTP/1.1 400 Bad Request\r\nAccess-Control-Allow-Origin: *\r\n\r\n").await;
                            return;
                        }

                        if parts[0] == "OPTIONS" {
                            let cors_resp = "HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, HEAD, OPTIONS\r\nAccess-Control-Allow-Headers: Range, Content-Type\r\nAccess-Control-Expose-Headers: Content-Range, Content-Length, Content-Type\r\n\r\n";
                            let _ = socket.write_all(cors_resp.as_bytes()).await;
                            return;
                        }

                        let is_head = parts[0] == "HEAD";
                        if parts[0] != "GET" && !is_head {
                            let _ = socket.write_all(b"HTTP/1.1 405 Method Not Allowed\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n\r\n").await;
                            return;
                        }

                        let path = parts[1];

                        // Parse query params. `url` is the base-64-decode-safe
                        // encoded target; `h_<name>` carry extra headers to send
                        // upstream (e.g. the UA/Referer required by googlevideo).
                        let query = path.split('?').nth(1).unwrap_or("");
                        let mut target_url = String::new();
                        let mut local_path = String::new();
                        let mut access_token: Option<String> = None;
                        let mut upstream_headers: Vec<(String, String)> = Vec::new();
                        for pair in query.split('&') {
                            if pair.is_empty() {
                                continue;
                            }
                            if let Some(eq) = pair.find('=') {
                                let k = &pair[..eq];
                                let val = decode(&pair[eq + 1..]).unwrap_or_default().to_string();
                                if k == "url" {
                                    target_url = val;
                                } else if k == "local" {
                                    local_path = val;
                                } else if k == "k" {
                                    access_token = Some(val);
                                } else if let Some(hk) = k.strip_prefix("h_") {
                                    // Only forward the headers the media host actually needs.
                                    // Previously ANY header name was forwarded, including
                                    // Authorization / Cookie / Host.
                                    let hk_lower = hk.to_ascii_lowercase();
                                    if FORWARDED_HEADERS.contains(&hk_lower.as_str())
                                        && !val.is_empty()
                                    {
                                        upstream_headers.push((hk_lower, val));
                                    }
                                }
                            }
                        }

                        // Host / Origin are needed by the access checks below.
                        let mut host_header: Option<String> = None;
                        let mut origin_header: Option<String> = None;
                        for line in req_str.lines() {
                            let lower = line.to_ascii_lowercase();
                            if lower.starts_with("host:") {
                                host_header = Some(line["host:".len()..].trim().to_string());
                            } else if lower.starts_with("origin:") {
                                origin_header = Some(line["origin:".len()..].trim().to_string());
                            }
                        }

                        if !local_path.is_empty() {
                            // Local progressive file branch (Sonora-port P4b) is
                            // handled after access control below (needs token +
                            // loopback checks first). Fall through.
                        } else if target_url.is_empty()
                            || (!target_url.starts_with("http://")
                                && !target_url.starts_with("https://"))
                        {
                            let _ = socket.write_all(b"HTTP/1.1 400 Bad Request\r\nAccess-Control-Allow-Origin: *\r\nContent-Type: text/plain\r\n\r\nCorrupted Target URL").await;
                            return;
                        }

                        // ---- Access control -------------------------------------------------
                        // Loopback is NOT a trust boundary: any local process, and any web
                        // page in the user's browser, can reach this port. This endpoint is
                        // a generic fetch-with-custom-headers primitive, so a third party
                        // must not be able to drive it.
                        //
                        // 1. Per-process token: only URLs minted by this app carry it, and
                        //    it dies with the process. A web page cannot guess it.
                        // 2. Host must target loopback (blocks DNS rebinding).
                        // 3. A browser Origin, when present, must be the app's own webview.
                        // 4. Only the header allowlist yt-dlp needs is forwarded (above).
                        if access_token.as_deref() != Some(security::random_token().as_str()) {
                            warn!(
                                "[StreamProxy] Rejected request with missing/invalid proxy token"
                            );
                            let _ = socket.write_all(b"HTTP/1.1 403 Forbidden\r\nAccess-Control-Allow-Origin: *\r\nContent-Type: text/plain\r\n\r\nForbidden").await;
                            return;
                        }
                        if let Some(h) = host_header.as_deref() {
                            if !security::is_loopback_host(h) {
                                warn!(
                                    "[StreamProxy] Rejected request with non-loopback Host header"
                                );
                                let _ = socket.write_all(b"HTTP/1.1 403 Forbidden\r\nAccess-Control-Allow-Origin: *\r\nContent-Type: text/plain\r\n\r\nForbidden").await;
                                return;
                            }
                        }
                        if let Some(o) = origin_header.as_deref() {
                            if !security::is_allowed_origin(o) {
                                warn!("[StreamProxy] Rejected request from disallowed Origin");
                                let _ = socket.write_all(b"HTTP/1.1 403 Forbidden\r\nAccess-Control-Allow-Origin: *\r\nContent-Type: text/plain\r\n\r\nForbidden").await;
                                return;
                            }
                        }

                        // Extract Range header if present
                        let mut range_header: Option<String> = None;
                        for line in req_str.lines() {
                            let lower = line.to_lowercase();
                            if lower.starts_with("range:") {
                                range_header = Some(line["range:".len()..].trim().to_string());
                            }
                        }

                        // ---- Local progressive file (Sonora-port P4b) ------------------
                        // `?local=<abs path>&k=<token>`: Range-capable file serve
                        // for completed `.m4a` downloads in `stream_cache/`.
                        // Path allowlist: must contain `stream_cache` + end `.m4a`
                        // (blocks arbitrary file read via token replay).
                        // Streams from disk with seek + bounded reads — never
                        // loads the whole file into RAM, and HEAD only stats.
                        if !local_path.is_empty() {
                            let lp = std::path::Path::new(&local_path);
                            // A real `stream_cache` directory component (not a
                            // substring) and no `..`, so a crafted path can't
                            // climb out of the cache.
                            use std::path::Component;
                            let in_cache = lp.is_absolute()
                                && !lp.components().any(|c| matches!(c, Component::ParentDir))
                                && lp.components().any(|c| c.as_os_str() == "stream_cache");
                            let ok_name =
                                in_cache && lp.extension().and_then(|e| e.to_str()) == Some("m4a");
                            if !ok_name {
                                let _ = socket.write_all(b"HTTP/1.1 403 Forbidden\r\nAccess-Control-Allow-Origin: *\r\nContent-Type: text/plain\r\n\r\nForbidden").await;
                                return;
                            }
                            let total = match tokio::fs::metadata(&local_path).await {
                                Ok(m) if m.is_file() && m.len() > 0 => m.len(),
                                _ => {
                                    let _ = socket.write_all(b"HTTP/1.1 404 Not Found\r\nAccess-Control-Allow-Origin: *\r\nContent-Type: text/plain\r\n\r\nNot found").await;
                                    return;
                                }
                            };
                            // Parse `bytes=start-end` / `bytes=start-` / suffix.
                            let (start, end, is_range) = parse_range(&range_header, total);
                            let (status_line, body_len, range_end) = if is_range {
                                let end = end.min(total.saturating_sub(1));
                                if start >= total || start > end {
                                    let _ = socket.write_all(format!("HTTP/1.1 416 Range Not Satisfiable\r\nAccess-Control-Allow-Origin: *\r\nContent-Range: bytes */{total}\r\n\r\n").as_bytes()).await;
                                    return;
                                }
                                (
                                    "HTTP/1.1 206 Partial Content\r\n".to_string(),
                                    end - start + 1,
                                    end,
                                )
                            } else {
                                (
                                    "HTTP/1.1 200 OK\r\n".to_string(),
                                    total,
                                    total.saturating_sub(1),
                                )
                            };
                            let mut hb = status_line;
                            hb.push_str("Access-Control-Allow-Origin: *\r\n");
                            hb.push_str("Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n");
                            hb.push_str("Access-Control-Expose-Headers: Content-Range, Content-Length, Content-Type, Accept-Ranges\r\n");
                            hb.push_str("Accept-Ranges: bytes\r\n");
                            // Label by content: files are named `.m4a` but
                            // are usually Opus/WebM (itag 251).
                            let content_type = {
                                let mut head = [0u8; 4];
                                let mut n = 0;
                                if let Ok(mut f) = tokio::fs::File::open(&local_path).await {
                                    n = f.read(&mut head).await.unwrap_or(0);
                                }
                                crate::progressive::sniff_audio_mime(&head[..n])
                            };
                            hb.push_str(&format!("Content-Type: {content_type}\r\n"));
                            hb.push_str(&format!("Content-Length: {body_len}\r\n"));
                            if is_range {
                                hb.push_str(&format!(
                                    "Content-Range: bytes {start}-{range_end}/{total}\r\n"
                                ));
                            }
                            hb.push_str("\r\n");
                            if socket.write_all(hb.as_bytes()).await.is_err() {
                                return;
                            }
                            if is_head {
                                // HEAD: headers only — no file I/O beyond the stat above.
                                return;
                            }
                            // GET: stream the requested byte window in 64 KiB
                            // chunks via seek + take. Constant memory.
                            let mut file = match tokio::fs::File::open(&local_path).await {
                                Ok(f) => f,
                                Err(_) => {
                                    return;
                                }
                            };
                            if file.seek(std::io::SeekFrom::Start(start)).await.is_err() {
                                return;
                            }
                            let mut remaining = body_len;
                            let mut buf = vec![0u8; 65536];
                            while remaining > 0 {
                                let want = (remaining.min(buf.len() as u64)) as usize;
                                match file.read(&mut buf[..want]).await {
                                    Ok(0) => break,
                                    Ok(n) => {
                                        remaining -= n as u64;
                                        if socket.write_all(&buf[..n]).await.is_err() {
                                            break;
                                        }
                                    }
                                    Err(_) => break,
                                }
                            }
                            return;
                        }

                        // Determine correct User-Agent from upstream_headers or target_url client parameter
                        let user_agent = if let Some((_, ua)) = upstream_headers
                            .iter()
                            .find(|(k, _)| k.eq_ignore_ascii_case("user-agent"))
                        {
                            ua.clone()
                        } else if target_url.contains("c=IOS") || target_url.contains("c=ios") {
                            "com.google.ios.youtube/19.29.1 (iPhone16,2; U; CPU iOS 17_5_1 like Mac OS X; en_US)".to_string()
                        } else if target_url.contains("c=ANDROID")
                            || target_url.contains("c=android")
                        {
                            "com.google.android.youtube/19.29.37 (Linux; U; Android 11; en_US)"
                                .to_string()
                        } else if target_url.contains("c=TVHTML5") || target_url.contains("c=tv") {
                            "Mozilla/5.0 (SmartHub; SMART-TV; U; Linux/SmartTV) AppleWebKit/537.42 (KHTML, like Gecko) SmartTV Safari/537.42".to_string()
                        } else {
                            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36".to_string()
                        };

                        // Fetch stream from target using the shared pooled client
                        // (Sonora-port P4a: connection reuse; UA goes per-request).
                        let mut req = if is_head {
                            PROXY_CLIENT.head(&target_url)
                        } else {
                            PROXY_CLIENT.get(&target_url)
                        };
                        // Per-request UA (was a per-request Client::builder before).
                        req = req.header("User-Agent", user_agent.clone());

                        if let Some(ref r) = range_header {
                            req = req.header("Range", r);
                        }
                        for (hk, hv) in &upstream_headers {
                            req = req.header(hk, hv);
                        }

                        // Upstream connect + first-byte budget: a stalled upstream must fail
                        // fast (502) instead of hanging the player forever. Body streaming
                        // after headers is unbounded (multi-minute audio).
                        let mut target_resp = match tokio::time::timeout(
                            std::time::Duration::from_secs(15),
                            req.send(),
                        )
                        .await
                        {
                            Ok(Ok(res)) => res,
                            Ok(Err(e)) => {
                                warn!("[StreamProxy] Upstream request failed: {}", e);
                                let err_resp = format!("HTTP/1.1 502 Bad Gateway\r\nAccess-Control-Allow-Origin: *\r\nContent-Type: text/plain\r\n\r\nStream Proxy Error: {}", e);
                                let _ = socket.write_all(err_resp.as_bytes()).await;
                                return;
                            }
                            Err(_) => {
                                warn!("[StreamProxy] Upstream request timed out after 15s");
                                let _ = socket.write_all(b"HTTP/1.1 504 Gateway Timeout\r\nAccess-Control-Allow-Origin: *\r\nContent-Type: text/plain\r\n\r\nUpstream Timeout").await;
                                return;
                            }
                        };

                        let status = target_resp.status();
                        let status_code = status.as_u16();
                        let reason = status.canonical_reason().unwrap_or("OK");

                        if status_code >= 400 {
                            // Attribute failures: include client type, itag and
                            // range so 403/404s can be compared against what the
                            // resolution-time probe sends for the same URL.
                            fn url_param(url: &str, key: &str) -> String {
                                let pat = format!("{}=", key);
                                match url.find(&pat) {
                                    Some(i) => url[i + pat.len()..]
                                        .split('&')
                                        .next()
                                        .unwrap_or("")
                                        .to_string(),
                                    None => "-".to_string(),
                                }
                            }
                            let host = target_url
                                .split("://")
                                .nth(1)
                                .and_then(|r| r.split('/').next())
                                .unwrap_or("-");
                            warn!(
                                "[StreamProxy] Upstream returned error status {} for target_url method={} host={} c={} itag={} range={:?} ua='{}'",
                                status_code, parts[0], host,
                                url_param(&target_url, "c"),
                                url_param(&target_url, "itag"),
                                range_header,
                                user_agent
                            );
                        } else {
                            info!(
                                "[StreamProxy] Upstream response status={} for target_url",
                                status_code
                            );
                        }

                        let mut header_bytes = format!("HTTP/1.1 {} {}\r\n", status_code, reason);
                        header_bytes.push_str("Access-Control-Allow-Origin: *\r\n");
                        header_bytes
                            .push_str("Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n");
                        header_bytes.push_str("Access-Control-Expose-Headers: Content-Range, Content-Length, Content-Type, Accept-Ranges\r\n");
                        header_bytes.push_str("Accept-Ranges: bytes\r\n");

                        if let Some(ct) = target_resp.headers().get("content-type") {
                            if let Ok(ct_str) = ct.to_str() {
                                header_bytes.push_str(&format!("Content-Type: {}\r\n", ct_str));
                            }
                        } else {
                            header_bytes.push_str("Content-Type: audio/mp4\r\n");
                        }

                        if let Some(cl) = target_resp.headers().get("content-length") {
                            if let Ok(cl_str) = cl.to_str() {
                                header_bytes.push_str(&format!("Content-Length: {}\r\n", cl_str));
                            }
                        }
                        if let Some(cr) = target_resp.headers().get("content-range") {
                            if let Ok(cr_str) = cr.to_str() {
                                header_bytes.push_str(&format!("Content-Range: {}\r\n", cr_str));
                            }
                        }

                        header_bytes.push_str("\r\n");

                        if socket.write_all(header_bytes.as_bytes()).await.is_err() {
                            return;
                        }

                        if is_head {
                            return;
                        }

                        // Stream chunks in real-time
                        while let Ok(Some(chunk)) = target_resp.chunk().await {
                            if socket.write_all(&chunk).await.is_err() {
                                break;
                            }
                        }
                    });
                }
            }
        });

        port
    }

    pub fn get_proxied_url(port: u16, original_url: &str) -> String {
        Self::get_proxied_url_with_headers(port, original_url, &HashMap::new())
    }

    /// Build a proxy URL for a completed progressive file (P4b).
    /// Served with full Range support by the `local` branch above.
    pub fn get_proxied_local_url(port: u16, abs_path: &str) -> String {
        format!(
            "http://127.0.0.1:{}/proxy?local={}&k={}",
            port,
            urlencoding::encode(abs_path),
            security::random_token()
        )
    }

    /// Build the local proxy URL for `original_url`, optionally embedding the
    /// critical request headers yt-dlp used for this stream. Bandcamp's
    /// `bcbits.com` URLs stream fine without them; googlevideo URLs often 403
    /// without the matching UA/Referer.
    pub fn get_proxied_url_with_headers(
        port: u16,
        original_url: &str,
        headers: &HashMap<String, String>,
    ) -> String {
        // `k` is the per-process access token the proxy requires (see
        // `security::random_token`). Without it any local process or web page
        // could use this endpoint as an open proxy.
        let mut url = format!(
            "http://127.0.0.1:{}/proxy?url={}&k={}",
            port,
            urlencoding::encode(original_url),
            security::random_token()
        );
        for (k, v) in headers {
            let key = k.to_ascii_lowercase();
            if FORWARDED_HEADERS.contains(&key.as_str()) && !v.is_empty() {
                url.push_str(&format!("&h_{}={}", key, urlencoding::encode(v)));
            }
        }
        url
    }
}

/// Parse `Range: bytes=start-end` → (start, end, is_range).
/// Suffix ranges (`bytes=-500`) serve the last 500 bytes; open ranges
/// (`bytes=123-`) serve to EOF. Clamped by caller to file length.
fn parse_range(header: &Option<String>, total: u64) -> (u64, u64, bool) {
    let Some(h) = header.as_deref() else {
        return (0, total.saturating_sub(1), false);
    };
    let spec = h.trim().strip_prefix("bytes=").unwrap_or("").trim();
    if spec.is_empty() {
        return (0, total.saturating_sub(1), false);
    }
    // Suffix: `-N`
    if let Some(suf) = spec.strip_prefix('-') {
        if let Ok(n) = suf.parse::<u64>() {
            if n == 0 || total == 0 {
                return (0, 0, true);
            }
            let n = n.min(total);
            return (total - n, total - 1, true);
        }
        return (0, total.saturating_sub(1), false);
    }
    let mut parts = spec.splitn(2, '-');
    let start = parts.next().unwrap_or("").parse::<u64>().unwrap_or(0);
    let end = parts
        .next()
        .filter(|s| !s.is_empty())
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or_else(|| total.saturating_sub(1));
    (start, end, true)
}
