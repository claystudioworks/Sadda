//! Deezer `BF_CBC_STRIPE` audio decryption — ported 1:1 from Sonora
//! `crates/music/src/deezer/decrypt.rs` (P10 Sonora parity).
//!
//! Scheme: the stream is split into 2048-byte blocks and only every third
//! block (0, 3, 6, …) is encrypted with Blowfish CBC, the cipher reset per
//! block against a fixed IV (`0x00..0x07`). The per-track key derives from
//! the track id and a 16-byte master secret: the two halves of the MD5 hex
//! of the track id, XORed against each other and against the master secret.
//!
//! The master secret is the same for every track and is extracted at
//! runtime from Deezer's own web player bundle (see [`secret`]). Nothing is
//! compiled in: when extraction fails, a secret the user configured
//! (`deezer_master_key` setting or `DEEZER_MASTER_KEY` env) is used if it
//! validates, otherwise Deezer streams are unavailable.
//!
//! Sadda does not stream Deezer yet — this module is the crypto half of a
//! future `media.deezer.com/v1/get_url` pipeline (Sonora
//! `deezer/client.rs` `MEDIA` + `stream.rs` opens the returned audio with
//! `decrypt::track_key` / `decrypt::Striped`). Callers wire it in exactly
//! there; [`deezer_decrypt_chunk`] is the chunk-level entry point.
//!
//! The whole module is intentionally uncalled until that pipeline lands, so
//! dead-code analysis would fire on every item; the scaffold is exercised
//! by its test suite instead.
#![allow(dead_code)]

use blowfish::cipher::{block_padding::NoPadding, BlockDecryptMut, InnerIvInit, KeyInit};
use blowfish::Blowfish;
use md5::{Digest, Md5};

/// Deezer's encryption block size.
pub const BLOCK: usize = 2048;

/// Every third block is encrypted.
const STRIPE: usize = 3;

/// The fixed IV of the BF_CBC_STRIPE scheme.
const IV: [u8; 8] = [0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07];

/// A page of the web player; the script bundle it names carries the master secret.
const WEB_PLAYER: &str = "https://www.deezer.com/en/channels/explore/";

/// The MD5 a correctly reassembled master secret hashes to.
const SECRET_MD5: &str = "7ebf40da848f4a0fb3cc56ddbe6c2d09";

/// The 16-byte master secret shared by every track.
pub type Secret = [u8; 16];

/// Derives the Blowfish key of one track: the two halves of the MD5 hex of the track id,
/// XORed against each other and against the master secret.
/// (Sonora `deezer/decrypt.rs` `track_key`.)
pub fn track_key(track_id: &str, secret: &Secret) -> Secret {
    let hash = format!("{:x}", Md5::digest(track_id.as_bytes()));
    let hash = hash.as_bytes();
    let mut key = [0u8; 16];
    for i in 0..16 {
        key[i] = hash[i] ^ hash[i + 16] ^ secret[i];
    }
    key
}

/// One track's Blowfish, keyed once so the key schedule is not rebuilt for every stripe.
/// Each encrypted block still starts its CBC chain afresh from the fixed IV.
/// (Sonora `deezer/decrypt.rs` `Cipher`.)
pub struct Cipher {
    blowfish: Blowfish,
}

impl Cipher {
    pub fn new(key: &Secret) -> Self {
        let blowfish =
            Blowfish::new_from_slice(key).expect("a 16-byte key is within blowfish's range");
        Self { blowfish }
    }

    /// Decrypts one block in place if its index lands on an encrypted stripe. Partial blocks
    /// (only possible at the very end of a track) arrive unencrypted.
    pub fn decrypt_block(&self, block: &mut [u8], index: u64) {
        if index % STRIPE as u64 != 0 || block.len() < BLOCK {
            return;
        }
        let decryptor =
            cbc::Decryptor::<Blowfish>::inner_iv_init(self.blowfish.clone(), &IV.into());
        if let Err(error) = decryptor.decrypt_padded_mut::<NoPadding>(block) {
            log::warn!("deezer: cannot decrypt block {index}: {error}");
        }
    }
}

/// Decrypts one chunk of a track's audio in place. `stream_offset` is the
/// chunk's byte offset from the start of the audio stream, so the stripe
/// parity can be recovered for chunks that do not start on a block boundary.
///
/// Only whole 2048-byte blocks inside the chunk are touched, aligned to the
/// stream's block grid: a partial block at either end is left as it is, and
/// a run at the head that does not start on a block boundary is skipped
/// (only whole blocks are ever encrypted, and only when they are aligned).
/// This is the entry point a future Sadda Deezer stream pipeline calls per
/// received chunk (Sonora does the same block accounting inside
/// `decrypt::Striped::feed`).
pub fn deezer_decrypt_chunk(chunk: &mut [u8], stream_offset: u64, key: &Secret) {
    let cipher = Cipher::new(key);
    // Bytes until the chunk's first stream-block-aligned boundary.
    let head = (BLOCK as u64 - stream_offset % BLOCK as u64) as usize % BLOCK;
    let mut off = head;
    let mut index = (stream_offset + head as u64) / BLOCK as u64;
    while off + BLOCK <= chunk.len() {
        let block = &mut chunk[off..off + BLOCK];
        cipher.decrypt_block(block, index);
        off += BLOCK;
        index += 1;
    }
}

/// The body of a Deezer track: every complete stripe decrypted as it lands, so what the
/// buffer holds is always in the clear. Portable from Sonora as-is for the future stream
/// pipeline; a partial block is kept back until the rest of it arrives.
/// (Sonora `deezer/decrypt.rs` `Striped`.)
pub struct Striped {
    cipher: Cipher,
    pending: Vec<u8>,
    blocks: u64,
}

impl Striped {
    pub fn new(key: &Secret) -> Self {
        Self {
            cipher: Cipher::new(key),
            pending: Vec::with_capacity(2 * BLOCK),
            blocks: 0,
        }
    }

    pub fn feed(&mut self, chunk: &[u8], out: &mut Vec<u8>) {
        self.pending.extend_from_slice(chunk);
        while self.pending.len() >= BLOCK {
            let mut block: Vec<u8> = self.pending.drain(..BLOCK).collect();
            self.cipher.decrypt_block(&mut block, self.blocks);
            self.blocks += 1;
            out.extend_from_slice(&block);
        }
    }

    pub fn flush(&mut self, out: &mut Vec<u8>) {
        // The tail is a partial block, and partial blocks are never encrypted.
        out.extend_from_slice(&self.pending);
        self.pending.clear();
    }
}

/// Fetches the master secret from the web player's script bundle: two URL-encoded 8-byte hex
/// arrays, reversed and interleaved, validated against a known MD5. When the bundle no longer
/// matches the extraction, falls back to `configured` (the user's own value) if it validates.
/// (Sonora `deezer/decrypt.rs` `secret`.)
pub async fn secret(http: &reqwest::Client, configured: Option<&str>) -> Result<Secret, String> {
    match fetch_secret(http).await {
        Ok(secret) => Ok(secret),
        Err(error) => {
            let fallback = configured
                .map(str::to_owned)
                .or_else(|| std::env::var("DEEZER_MASTER_KEY").ok())
                .and_then(|s| parse_secret(&s));
            match fallback {
                Some(secret) => {
                    log::warn!("deezer: cannot extract the stream secret ({error}); using the configured one");
                    Ok(secret)
                }
                None => Err(format!(
                    "deezer: cannot extract the stream secret ({error}) and none is configured"
                )),
            }
        }
    }
}

/// A user-supplied master secret: exactly 16 bytes that hash to the known MD5.
pub fn parse_secret(raw: &str) -> Option<Secret> {
    let bytes: Secret = raw.trim().as_bytes().try_into().ok()?;
    (format!("{:x}", Md5::digest(bytes)) == SECRET_MD5).then_some(bytes)
}

async fn fetch_secret(http: &reqwest::Client) -> Result<Secret, String> {
    let html = http
        .get(WEB_PLAYER)
        .send()
        .await
        .map_err(|e| format!("cannot reach the deezer web player: {e}"))?
        .error_for_status()
        .map_err(|e| format!("the deezer web player refused the visit: {e}"))?
        .text()
        .await
        .map_err(|e| format!("cannot read the deezer web player page: {e}"))?;

    let bundle = find_bundle(&html).ok_or("the web player names no script bundle")?;
    let source = http
        .get(bundle.as_str())
        .send()
        .await
        .map_err(|e| format!("cannot fetch the web player bundle: {e}"))?
        .error_for_status()
        .map_err(|e| format!("the web player bundle refused the visit: {e}"))?
        .text()
        .await
        .map_err(|e| format!("cannot read the web player bundle: {e}"))?;

    let first = find_half(&source, 0x61, 0x67).ok_or("the bundle holds no first key half")?;
    let second = find_half(&source, 0x31, 0x34).ok_or("the bundle holds no second key half")?;

    let mut secret = [0u8; 16];
    for i in 0..8 {
        secret[i * 2] = first[i];
        secret[i * 2 + 1] = second[i];
    }
    let hash = format!("{:x}", Md5::digest(secret));
    if hash != SECRET_MD5 {
        return Err(format!(
            "the extracted stream secret fails validation ({hash})"
        ));
    }
    Ok(secret)
}

/// The `app-web` script url in the player page, without pulling in a regex engine.
fn find_bundle(html: &str) -> Option<String> {
    let mut rest = html;
    while let Some(at) = rest.find("app-web") {
        // walk back to the start of the url
        let head = &rest[..at];
        let Some(from) = head.rfind("https://") else {
            rest = &rest[at + 7..];
            continue;
        };
        let tail = &rest[from..];
        let Some(end) = tail.find('"') else {
            rest = &rest[at + 7..];
            continue;
        };
        let url = &tail[..end];
        if url.ends_with(".js") {
            return Some(url.to_owned());
        }
        rest = &rest[at + 7..];
    }
    None
}

/// One 8-byte half of the secret, found in the bundle as a URL-encoded hex array that starts
/// with `first` and ends with `last`: `0x61%2C…%2C0x67`. Returned reversed.
fn find_half(source: &str, first: u8, last: u8) -> Option<[u8; 8]> {
    let needle = format!("0x{first:02x}%2C");
    let terminator = format!("0x{last:02x}");
    let mut rest = source;
    while let Some(at) = rest.find(&needle) {
        let candidate = &rest[at..];
        let bytes = parse_half(candidate, &terminator);
        rest = &rest[at + needle.len()..];
        if let Some(bytes) = bytes {
            return Some(bytes);
        }
    }
    None
}

/// Parses `0xNN%2C…` up to and including `terminator` into 8 reversed bytes. None when the
/// window is not exactly 8 bytes.
fn parse_half(candidate: &str, terminator: &str) -> Option<[u8; 8]> {
    let end = candidate.find(terminator)? + terminator.len();
    if end > 8 * "0xNN%2C".len() {
        return None;
    }
    let mut bytes = Vec::with_capacity(8);
    for part in candidate[..end].split("%2C") {
        let hex = part.strip_prefix("0x")?;
        bytes.push(u8::from_str_radix(hex, 16).ok()?);
    }
    bytes.reverse();
    <[u8; 8]>::try_from(bytes.as_slice()).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Known vector, generated offline with pycryptodome (Blowfish CBC, no
    /// padding, IV 0x00..0x07) from the Sonora key schedule for track id
    /// `3135556`. `VECTOR_KEY_HEX` is that track's derived Blowfish key.
    const VECTOR_TRACK: &str = "3135556";
    /// A synthetic master secret (not Deezer's) and the key it derives for
    /// `VECTOR_TRACK`, computed with Python's hashlib.
    const TEST_SECRET: Secret = *b"0123456789abcdef";
    const TEST_SECRET_TRACK_KEY_HEX: &str = "3b693134386b6d636d666264666e306e";
    const VECTOR_KEY_HEX: &str = "6c6c666b39662c37652575603c643439";
    const VECTOR_CIPHERTEXT_HEX: &str = "78e85e0324126beb4201d12bdb69c0cd6f6a440691a270b4f9d6f4084ba47d6d2c78599b2f1d1e217fd5559a04ab6e9e79789dd57df6c2e758806535c1701c104c04fb9158a1f4c630df0790a12a1415ffa1f39d6854b10dccd1d18036ef73309eab5fa41a0ff69be4cd8426214ef9fe9fb249d457d61976d8b3e58ffb5c3e83cf7f4b8fbf3e43e5b8b6954a6d9775d4366c7dbb2c4a5fc7bb1812fcc57209d9899ea085bde6177ac5d1127b2ae6badc1e23a5d360783448b5f2f0e112f9d6bd1c451b30e30617b261fef7134eca8cf7c191f4b5f21d9f3784d02c24f6f8d5665e0040f2a5e3d0d32a87debfa89fc77a6452857a8a5339ce2939139422722d3fdcb0e9c292ff6db6af38230584ac27a9d7899d2b4ee948b48b8dfbf6628ce2fbca8f6c85f01f055513fbdaf42df6749e92e6744cb3291b771bbc1eebdd471e835555f2ad4818642dbad98aae328c28df0ef0facf8fe8ef5cbd8939b9199a5bdcbb9ccf84fa70f4dd4ffd9a81ab67eee36142a5aa7ab7f4de91cbdb85007e9e188c81413ac9b3ecf4ad8500f499f10917c7ea66498b97b64d3dbfe8e0316693c0485cb88bd99251d0f9cc768ad8fc9476c6044b88245d0435ec2a47d0b856147521644caed8a599d6d0401b2b452d06ddf889f1e0b66b45755d97cf99bafb0d35435d990f0a02ed07ab33af9cb57f6c26a74755b1f73a43d414e199538358d221c714eaab007386cc4436eb748fc23a3999ff36b384cbbec09dde24444f1b1a5fa0ac24ebcb24a3fac3983b23fea88e4e675d60c0335bba5113e5624f2704249211a6f2b9c520a19d7489014ece747dbea7604419986b565d6035db05244a2f0f2d94464c0aa564da761b4f79883f178dedc1a4b64d41c07682dec201b86de1ff4209fc233c246435d4f2b69e2f0f25e7a79b7fab248cac38530b3db74b5f1a4dedcdc812324f5dfa72e6584cc89d734945ecc6ed5a6bed25f398a60ac602adc48b33db426882e3a081d507c584eab9480007bfff8318f0b7c3d941c9ff7e21f212f9c88782cc7a2295692ef8016b9d75975655b57a92443dd4c51b7bbbf5ca5e1ad3c0780614587caad5e26a65784678e00006c41fe87afbcba387fe1faf165d118446814c0b5725d0d4e630514bedb0a73b18819b59e5a6aac30254694a3937e1be266e9ca2cc3977f7a71c5448fd70644285976e54a9bc3be16a2762b4bb9d3b50418427ca06ccb69fbd73e7a4a8b3b103ff619eca5bc6ec988f2477a125720f6db9f6f1fa562d7c14545a45140460fe62aa9648f9441ae967863cb51d7fc121198f54057c28a54858bb6b055a4fbeaa636952226f82f089410d4d6f14741695dcf3a0b3319701bad897aea7aaf2a9f619c4e930c79f828cacaac8e33886fd4efbd863d673a541fb44793c63c53a55559ceb65ee6c793758d5d9a4a35874d331581f5040a42fb9965bf9d59ccfdb4a52617eb3e41fe6778b49fa12277782c41a7a0636c725e1ca39bf059dde691c078e64e8a509af85a5ea7408f84b0536c987108cb158ce132c985d268e7058171a75eaaf0a20a27be57a3e8d752d6a55e56a76e51afbc4564464e7f98928b935a9cd588d0ecb844b774ec3abe22a95f6c7878539d24b52edf6d3b13ce4713387830f52e2066f08c26238569c3b14617dd0541498aa6a61a3200027a8988628979f45831e2326dd3c7a9410a79a70a6defdec8c0f10c20b264efb14ef2987c284ae54112a30a5633d09e4aa4cef4db63e5c5ca292da7bf5a85bd9fd4739d341d0180640e3ee1af32015409ce39404a06cc4ab95abb576587077695be1612e51103a6cfc66a4c8d59593b7629c46d0bb58f09086a2933bc4f52e5ddb33b71e071f7c0e27d265a357c21510dcdc66964209010b6d815e0872b64b92d90f249aad3dea60a689879f417f723205cc14d67e24ba8a51d04fe3d162d2d932a489f125564b76121ce2a982d0700b9ad8a46c92b8fcf9903985f78ab2fe43238201f60629725ea32bea7c36dfc1d94b010ba04ffe3b0efc533500a851e5a1a17365cf364bd79766f86e59b4908c3a6daa790e398ba4c1b4d0da1807b7b2bd4cdedd982fde12ab11ebb270ae06e92ccc8f08e02b0bb87a1c80027783d4a615b7c0ef50329d66cde166abdc4d497b1150c8026a29e7802c799dcafd1db1918eeeeede6003a17232ce81d9bbbd238fe66004f3d12a81e775cfa58033d69c4d9aa3016c06f302da13ebfc866aaed5f2058b847b02ac8d2d472896d9c745b5db23aa4379dd274d0cb1ad52c358b0cf2d38a1f123b9a352405ec64ce9911ac2581d678a2d7f9927f06b7bf78ff3ccf81c4413b8e6d8e701241f8c211a095151054afd63032a216dd91e55d1183b3abae134fc0832f5e8d0b7443612003b02f0cb7f6ce1427dd4cdd37f4d1a0cef3d36dd81f6b43f11faa672930ba325377efa39f5f4cdbb6f2a32ab851294563c5275f308ebfcc3b4a8df7a0a3dcd157bd73fffb323edffa7b450ab519ca232cdca4dc41c925224364c5e62f6c656ce271d7afbf6f2afb98795fb8852231fcdf3502765187a08a989a5a1c0f79c0233791b44adf7bc1df1d4b02033cec35f165cead330d7120b179f5c29167e080a679f6c7cca60e71cfe1ecaa3320289774c8e627a4ec8d5c4b9e409ccaffa74e2fd737b15c63e7fd33b6f27771c35977d71036bd9f0beb94b7de288e60fd4bf8ef136370807465261a8c432edb4a68cddb61644855d9cf4496402f18e783c37bfde10c948a21de2022993dca029c13501f23e465bca2fda3669374c1375e315e2644f2271912e522fc1e2ccc57ad2d016bfd034436dd7a843693dbcbc4a4e6661ea54157881503601d259998cb466d5414c26772b7649d7cf01eada6a61";

    fn plaintext() -> [u8; BLOCK] {
        let mut b = [0u8; BLOCK];
        for (i, x) in b.iter_mut().enumerate() {
            *x = ((i * 7 + 3) % 256) as u8;
        }
        b
    }

    fn ciphertext() -> Vec<u8> {
        hex::decode(VECTOR_CIPHERTEXT_HEX).expect("vector is valid hex")
    }

    fn vector_key() -> Secret {
        hex::decode(VECTOR_KEY_HEX)
            .expect("vector is valid hex")
            .try_into()
            .expect("16 bytes")
    }

    #[test]
    fn track_key_xors_md5_halves_with_the_secret() {
        let key = track_key(VECTOR_TRACK, &TEST_SECRET);
        assert_eq!(hex::encode(key), TEST_SECRET_TRACK_KEY_HEX);
    }

    #[test]
    fn rejects_secrets_that_fail_validation() {
        assert!(parse_secret("0123456789abcdef").is_none());
        assert!(parse_secret("too short").is_none());
    }

    #[test]
    fn decrypts_the_known_bf_cbc_stripe_vector() {
        let key = vector_key();
        let mut block = ciphertext();
        Cipher::new(&key).decrypt_block(&mut block, 0);
        assert_eq!(block, plaintext());
    }

    #[test]
    fn leaves_unencrypted_stripes_and_partial_blocks_untouched() {
        let key = vector_key();
        let cipher = Cipher::new(&key);

        // Blocks 1 and 2 (indices % 3 != 0) are not encrypted: no change.
        for index in [1u64, 2] {
            let mut block = plaintext();
            cipher.decrypt_block(&mut block, index);
            assert_eq!(block, plaintext(), "block {index} must stay clear");
        }
        // A partial block (track tail) is never encrypted: no change.
        let mut tail = plaintext()[..BLOCK - 1].to_vec();
        let before = tail.clone();
        cipher.decrypt_block(&mut tail, 0);
        assert_eq!(tail, before);
    }

    #[test]
    fn chunk_api_decrypts_stripes_at_any_stream_offset() {
        let key = vector_key();
        // Six consecutive blocks of mixed stripes, all starting at offset 0
        // (blocks 0 and 3 are encrypted, the rest arrive in the clear).
        let mut mixed = Vec::new();
        for i in 0..6u64 {
            if i % 3 == 0 {
                mixed.extend_from_slice(&ciphertext());
            } else {
                mixed.extend_from_slice(&plaintext());
            }
        }

        // Whole-stream chunk at offset 0: stripes 0 and 3 decrypt.
        let mut stream = mixed.clone();
        deezer_decrypt_chunk(&mut stream, 0, &key);
        assert_eq!(stream, {
            let mut expected = Vec::new();
            for _ in 0..6 {
                expected.extend_from_slice(&plaintext());
            }
            expected
        });

        // A chunk that starts mid-block (offset 1000 lands inside block 0):
        // only whole, block-aligned windows are decrypted, so this chunk
        // (full aligned blocks 1 and 2, partial block 3) must be untouched.
        let mut chunk = mixed[1000..1000 + 3 * BLOCK].to_vec();
        let before = chunk.clone();
        deezer_decrypt_chunk(&mut chunk, 1000, &key);
        assert_eq!(chunk, before);

        // A chunk starting exactly on block 1 of the mixed stream decrypts
        // its block 3 (aligned window) and leaves 1 and 2 alone.
        let mut chunk = mixed[BLOCK..4 * BLOCK].to_vec();
        deezer_decrypt_chunk(&mut chunk, BLOCK as u64, &key);
        let mut expected = Vec::new();
        for _ in 1..4u64 {
            expected.extend_from_slice(&plaintext());
        }
        assert_eq!(chunk, expected);
    }

    #[test]
    fn striped_body_decrypts_in_order_and_flushes_the_tail() {
        let key = vector_key();
        let mut striped = Striped::new(&key);
        let mut out = Vec::new();
        // Feed the encrypted block 0 in two ragged chunks.
        striped.feed(&ciphertext()[..777], &mut out);
        striped.feed(&ciphertext()[777..], &mut out);
        assert_eq!(out, plaintext());
        // Blocks 1 and 2 arrive unencrypted (not stripes).
        striped.feed(&plaintext(), &mut out);
        striped.feed(&plaintext(), &mut out);
        // Block 3 is encrypted again; a partial tail follows.
        striped.feed(&ciphertext(), &mut out);
        striped.feed(&plaintext()[..10], &mut out);
        assert_eq!(out.len(), 4 * BLOCK);
        assert_eq!(&out[3 * BLOCK..4 * BLOCK], &plaintext()[..BLOCK]);
        let mut flushed = Vec::new();
        striped.flush(&mut flushed);
        assert_eq!(flushed, plaintext()[..10]);
    }
}
