/**
 * Friendly error mapper — never surface raw Supabase / PostgREST / Tauri
 * backend text to users. Raw messages leak schema details ("relation
 * bug_reports does not exist", "JWT expired", PostgREST hints) and read as
 * gibberish. Log the raw error, show a generic actionable string.
 */

export function friendlyAuthError(raw: unknown, lang: string = 'en'): string {
  const isAr = lang === 'ar';
  const msg = String((raw as { message?: unknown } | null | undefined)?.message ?? raw ?? '').toLowerCase();

  if (msg.includes('already registered') || msg.includes('already exists') || msg.includes('duplicate') || msg.includes('user already')) {
    return isAr ? 'يوجد حساب بهذا البريد بالفعل. جرّب تسجيل الدخول.' : 'An account with this email already exists. Try signing in.';
  }
  if (msg.includes('invalid login') || msg.includes('invalid email or password') || msg.includes('invalid credentials')) {
    return isAr ? 'البريد أو كلمة المرور غير صحيحة.' : 'Invalid email or password.';
  }
  if (msg.includes('email not confirmed') || msg.includes('not confirmed') || msg.includes('verify')) {
    return isAr ? 'تحقق من بريدك الإلكتروني لتفعيل الحساب أولاً.' : 'Please verify your email address first. Check your inbox.';
  }
  if (msg.includes('weak password') || msg.includes('password should be') || msg.includes('password is too')) {
    return isAr ? 'كلمة المرور ضعيفة. استخدم 8 أحرف على الأقل.' : 'Password is too weak. Use at least 8 characters.';
  }
  if (msg.includes('rate limit') || msg.includes('too many') || msg.includes('rate_limited')) {
    return isAr ? 'محاولات كثيرة. انتظر قليلاً ثم حاول مجددًا.' : 'Too many attempts. Wait a moment and try again.';
  }
  if (msg.includes('network') || msg.includes('fetch') || msg.includes('failed to fetch') || msg.includes('unreachable')) {
    return isAr ? 'تعذّر الوصول إلى خدمة الحسابات. تحقق من اتصالك.' : 'Could not reach the account service. Check your connection.';
  }
  // Fallback: generic, no backend text.
  return isAr ? 'تعذّر إتمام العملية. حاول مجددًا.' : 'Something went wrong. Please try again.';
}
