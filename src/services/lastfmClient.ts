/**
 * Single Last.fm API client — one fetch implementation for every caller.
 *
 * Before this module existed the request/URL-building/error-mapping pattern
 * was copy-pasted three ways: lastfmService's `apiGet`/`apiSignedGet`/
 * `apiSignedPost`, catalogService's inline `ws.audioscrobbler.com` URLs with
 * `fetchWithTimeout`, and catalogService's raw `fetch(...).then(r.ok ? r.json()
 * : null)` one-liners. All callers now go through `lfmFetch*` below.
 */
import { md5 } from 'js-md5';
import { isTauriEnvironment, TauriBackendService } from '../utils/tauriBackend';

export const LFM_API_ROOT = 'https://ws.audioscrobbler.com/2.0/';

// Last.fm API credentials.
// - API key (public, sent in every URL): the user's `lastfm_api_key` setting,
//   else the optional build-time VITE_LASTFM_API_KEY.
// - API secret: never in the JS bundle. Signatures are computed in Rust
//   (`lastfm_sign`), which reads the secret from the OS keychain.
// An apiKey/apiSecret override may still be passed explicitly.
const BUILD_API_KEY = (import.meta.env.VITE_LASTFM_API_KEY || '').trim();
let userApiKey = '';
// Resolves once the user's stored key (if any) has been read from settings.
// API calls await it so a scrobble fired during app startup can't race the
// settings read and die with "API key is not configured".
let userApiKeyLoaded: Promise<void> = Promise.resolve();

/** Use the API key the user entered in Settings (empty = build default). */
export function setLastfmApiKey(key: string | null | undefined): void {
  userApiKey = (key || '').trim();
}

if (isTauriEnvironment()) {
  userApiKeyLoaded = TauriBackendService.getAppSetting('lastfm_api_key')
    .then((k) => setLastfmApiKey(k))
    .catch(() => { /* no stored key: build default applies */ });
}

/** Callers with an explicit apiKey never depend on the settings read. */
async function awaitUserApiKey(opts: LfmClientOptions): Promise<void> {
  if (opts.apiKey) return;
  await userApiKeyLoaded;
}

export interface LfmClientOptions {
  /** API key override (catalogService supplies its own fallback key). */
  apiKey?: string;
  apiSecret?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/** Session-auth error codes that callers may treat as "just re-auth" instead of throwing. */
export const LFM_AUTH_ERROR_CODES = [4, 13, 14, 15];

export class LastfmError extends Error {
  code?: number;
  constructor(message: string, code?: number) {
    super(message);
    this.name = 'LastfmError';
    this.code = code;
  }
}

export function resolveLfmApiKey(opts: LfmClientOptions = {}): string {
  const key = (opts.apiKey || userApiKey || BUILD_API_KEY).trim();
  if (!key) throw new Error('Last.fm API key is not configured. Add it in Settings → Sources → Last.fm.');
  return key;
}

/** `api_sig` for a signed call: in Rust (keychain secret) unless an explicit secret is given. */
async function signParams(sigParams: Record<string, string>, opts: LfmClientOptions): Promise<string> {
  const explicit = (opts.apiSecret || '').trim();
  if (explicit) {
    return md5hex(Object.keys(sigParams).sort().map(k => `${k}${sigParams[k]}`).join('') + explicit);
  }
  if (!isTauriEnvironment()) {
    throw new LastfmError('Signed Last.fm calls need the desktop app.');
  }
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<string>('lastfm_sign', { params: sigParams });
}

function buildQuery(method: string, params: Record<string, string>, apiKey: string): URLSearchParams {
  const q = new URLSearchParams({ method, api_key: apiKey, format: 'json' });
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') q.set(k, String(v));
  }
  return q;
}

/**
 * `api_sig` must cover exactly the parameters that are sent. `buildQuery`
 * drops undefined/null/'' values from the request, so they must be dropped
 * from the signature input too — Last.fm verifies the signature over the
 * received params only and rejects the call with error 13 otherwise.
 */
function signedSigParams(
  method: string,
  params: Record<string, string>,
  apiKey: string
): Record<string, string> {
  const sigParams: Record<string, string> = { method, api_key: apiKey };
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') sigParams[k] = String(v);
  }
  return sigParams;
}

async function request(url: string, init: RequestInit, opts: LfmClientOptions): Promise<{ status: number; data: any }> {
  const controller = new AbortController();
  const timeoutMs = opts.timeoutMs ?? 12_000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  if (opts.signal) {
    if (opts.signal.aborted) controller.abort();
    else opts.signal.addEventListener('abort', onAbort, { once: true });
  }
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const data = await res.json().catch(() => null);
    return { status: res.status, data: data || {} };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new LastfmError(`Last.fm request timed out after ${timeoutMs}ms`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * GET a public (unsigned) Last.fm method. Throws LastfmError on HTTP or API
 * error responses. Use `lfmFetchRaw` when you want the JSON even on error.
 */
export async function lfmFetch(
  method: string,
  params: Record<string, string> = {},
  opts: LfmClientOptions = {}
): Promise<any> {
  const data = await lfmFetchRaw(method, params, opts);
  if (data?.error) throw new LastfmError(data?.message || `Last.fm API error ${data.error}`, data.error);
  return data;
}

/**
 * GET a public method and resolve to the parsed JSON regardless of the API's
 * success flag — the JSON `error`/`message` fields are left for the caller to
 * interpret. Rejects only on network/timeout failures.
 */
export async function lfmFetchRaw(
  method: string,
  params: Record<string, string> = {},
  opts: LfmClientOptions = {}
): Promise<any> {
  await awaitUserApiKey(opts);
  const key = resolveLfmApiKey(opts);
  const q = buildQuery(method, params, key);
  const { status, data } = await request(`${LFM_API_ROOT}?${q.toString()}`, { method: 'GET' }, opts);
  if (status >= 500) throw new LastfmError(`Last.fm returned HTTP ${status}`);
  return data;
}

/**
 * Signed GET (scrobble/auth methods). Requires an API secret. Auth-error
 * responses (codes 4/13/14/15) are returned as data so the auth flow can
 * surface "please re-authenticate" instead of throwing.
 */
export async function lfmSignedFetch(
  method: string,
  params: Record<string, string> = {},
  opts: LfmClientOptions = {}
): Promise<any> {
  await awaitUserApiKey(opts);
  const key = resolveLfmApiKey(opts);
  const q = buildQuery(method, params, key);
  const sigParams = signedSigParams(method, params, key);
  q.set('api_sig', await signParams(sigParams, opts));
  const { status, data } = await request(`${LFM_API_ROOT}?${q.toString()}`, { method: 'GET' }, opts);
  if (data?.error) {
    if (LFM_AUTH_ERROR_CODES.includes(data.error)) return data;
    throw new LastfmError(data?.message ? String(data.message) : `Last.fm API error ${data.error}`, data.error);
  }
  if (status >= 500) throw new LastfmError(`Last.fm returned HTTP ${status}`);
  return data;
}

/**
 * Signed POST (scrobble/updateNowPlaying). Auth-error responses are returned
 * as data (see lfmSignedFetch) so callers can detect and re-auth.
 */
export async function lfmSignedPost(
  method: string,
  params: Record<string, string> = {},
  opts: LfmClientOptions = {}
): Promise<any> {
  await awaitUserApiKey(opts);
  const key = resolveLfmApiKey(opts);
  const body = buildQuery(method, params, key);
  const sigParams = signedSigParams(method, params, key);
  body.set('api_sig', await signParams(sigParams, opts));
  const { status, data } = await request(LFM_API_ROOT, { method: 'POST', body }, opts);
  if (data?.error) {
    if (LFM_AUTH_ERROR_CODES.includes(data.error)) return data;
    throw new LastfmError(data?.message ? String(data.message) : `Last.fm API error ${data.error}`, data.error);
  }
  if (status >= 500) throw new LastfmError(`Last.fm returned HTTP ${status}`);
  return data;
}

export function md5hex(input: string): string {
  return md5(input);
}
