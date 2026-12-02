/**
 * Errors that cross the Tauri boundary.
 *
 * Every Rust command returns `Result<T, AppError>`, which `invoke()` rejects
 * with as `{ code, detail }` (see src-tauri/src/error.rs). Branch on `code`;
 * `detail` is for logs and "technical reason" surfaces only, never parse it.
 *
 * The list below must match `ALL_CODES` in error.rs: `errors.contract.test.ts`
 * fails when they drift.
 */
export const BACKEND_ERROR_CODES = [
  'invalid_input',
  'not_found',
  'network',
  'timeout',
  'rate_limited',
  'auth',
  'youtube_bot_challenge',
  'unsupported',
  'stream_expired',
  'tool_outdated',
  'unavailable',
  'upstream',
  'io',
  'storage',
  'internal',
] as const;

export type BackendErrorCode = (typeof BACKEND_ERROR_CODES)[number];

export interface BackendError {
  code: BackendErrorCode;
  detail: string;
}

const KNOWN = new Set<string>(BACKEND_ERROR_CODES);

/** True for a value shaped like a serialized `AppError` with a known code. */
export function isBackendError(e: unknown): e is BackendError {
  return (
    typeof e === 'object' &&
    e !== null &&
    typeof (e as { code?: unknown }).code === 'string' &&
    KNOWN.has((e as { code: string }).code)
  );
}

/**
 * Normalise whatever `invoke()` rejected with. A typed error passes through;
 * anything else (a plain string from a command that has not been converted, an
 * `Error`, a failure of the IPC layer itself) becomes `internal`.
 */
export function asBackendError(e: unknown): BackendError {
  if (isBackendError(e)) return { code: e.code, detail: typeof e.detail === 'string' ? e.detail : '' };
  if (typeof e === 'string') return { code: 'internal', detail: e };
  if (e instanceof Error) return { code: 'internal', detail: e.message };
  return { code: 'internal', detail: '' };
}

/** `true` when `e` is a backend error whose code is one of `codes`. */
export function hasBackendCode(e: unknown, ...codes: BackendErrorCode[]): boolean {
  return codes.includes(asBackendError(e).code);
}

const MESSAGES: Record<BackendErrorCode, { en: string; ar: string }> = {
  invalid_input: { en: 'That input was not accepted.', ar: 'لم يتم قبول هذا المدخل.' },
  not_found: { en: 'Not found.', ar: 'غير موجود.' },
  network: { en: 'Could not reach the service. Check your connection.', ar: 'تعذّر الوصول إلى الخدمة. تحقق من اتصالك.' },
  timeout: { en: 'That took too long. Try again.', ar: 'استغرق الأمر وقتًا طويلًا. حاول مجددًا.' },
  rate_limited: { en: 'Too many requests. Wait a moment and try again.', ar: 'طلبات كثيرة. انتظر قليلًا ثم حاول مجددًا.' },
  auth: { en: 'Sign in again to continue.', ar: 'سجّل الدخول مجددًا للمتابعة.' },
  youtube_bot_challenge: { en: 'YouTube asked yt-dlp to confirm this request.', ar: 'طلب YouTube تأكيد هذا الطلب.' },
  unsupported: { en: 'This source is not supported.', ar: 'هذا المصدر غير مدعوم.' },
  stream_expired: { en: 'The stream expired. Try again.', ar: 'انتهت صلاحية البث. حاول مجددًا.' },
  tool_outdated: { en: 'A helper tool is out of date. Update it and try again.', ar: 'إحدى الأدوات قديمة. حدّثها وحاول مجددًا.' },
  unavailable: { en: 'This feature is not available right now.', ar: 'هذه الميزة غير متاحة حاليًا.' },
  upstream: { en: 'The service returned an error. Try again later.', ar: 'أعادت الخدمة خطأً. حاول لاحقًا.' },
  io: { en: 'A file could not be read or written.', ar: 'تعذّرت قراءة ملف أو كتابته.' },
  storage: { en: 'Local data could not be read.', ar: 'تعذّرت قراءة البيانات المحلية.' },
  internal: { en: 'Something went wrong.', ar: 'حدث خطأ ما.' },
};

/** A user-safe sentence for `e`, chosen by code (never the raw detail). */
export function backendErrorMessage(e: unknown, lang: string = 'en'): string {
  const { code } = asBackendError(e);
  return MESSAGES[code][lang === 'ar' ? 'ar' : 'en'];
}
