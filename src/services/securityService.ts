import { supabase, isCloudConfigured } from './supabaseClient';
import { SADDA_WEB_URL } from './saddaCloud';
import { createLogger } from '../utils/logger';

const log = createLogger('SecurityService');

const DEVICE_ID_KEY = 'sadda_device_installation_id';

export interface AppAccessResult {
  allowed: boolean;
  blockType?: 'banned' | 'killswitch' | 'outdated_version';
  title?: string;
  titleAr?: string;
  message?: string;
  messageAr?: string;
  downloadUrl?: string;
}

export interface BugReportInput {
  whatHappened: string;
  whereItHappened: string;
  expectedBehaviour: string;
  userId?: string | null;
  username?: string | null;
  email?: string | null;
  language?: string;
}

/**
 * Gets or initializes a unique persistent device installation identifier.
 */
export function getDeviceId(): string {
  try {
    let deviceId = localStorage.getItem(DEVICE_ID_KEY);
    if (!deviceId) {
      deviceId = `dev_${Date.now()}_${Math.random().toString(36).substring(2, 10)}_${Math.random().toString(36).substring(2, 10)}`;
      localStorage.setItem(DEVICE_ID_KEY, deviceId);
      log.debug('Generated new device installation identifier', { deviceId });
    }
    return deviceId;
  } catch {
    return 'unknown_device';
  }
}

/**
 * Retrieves client system metadata including version and OS platform.
 */
export async function getClientSystemInfo(): Promise<{
  appVersion: string;
  os: string;
  userAgent: string;
  deviceId: string;
}> {
  let appVersion = '1.0.2';
  let os = 'Unknown OS';

  try {
    const { getVersion } = await import('@tauri-apps/api/app');
    appVersion = await getVersion();
  } catch {
    // Non-Tauri fallback
  }

  try {
    const nav = typeof navigator !== 'undefined' ? navigator : null;
    if (nav) {
      if (nav.userAgent.includes('Win')) os = 'Windows';
      else if (nav.userAgent.includes('Mac')) os = 'macOS';
      else if (nav.userAgent.includes('Linux')) os = 'Linux';
      else os = nav.userAgent;
    }
  } catch {
    // Default os
  }

  return {
    appVersion,
    os,
    userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
    deviceId: getDeviceId(),
  };
}

/**
 * Compares two semantic version strings (e.g. "1.0.1" vs "1.1.0").
 * Returns -1 if v1 < v2, 0 if v1 == v2, 1 if v1 > v2.
 */
function compareSemver(v1: string, v2: string): number {
  const p1 = v1.replace(/[^0-9.]/g, '').split('.').map(Number);
  const p2 = v2.replace(/[^0-9.]/g, '').split('.').map(Number);
  const len = Math.max(p1.length, p2.length);
  for (let i = 0; i < len; i++) {
    const num1 = p1[i] || 0;
    const num2 = p2[i] || 0;
    if (num1 > num2) return 1;
    if (num1 < num2) return -1;
  }
  return 0;
}

/**
 * Queries Supabase to verify if this client/user/device has access to run the app.
 * Checks global kill switch, minimum supported version, and active bans.
 */
export async function verifyAppAccess(user?: { id?: string; email?: string } | null): Promise<AppAccessResult> {
  // No cloud backend in this build: there is nothing to check against.
  if (!isCloudConfigured()) return { allowed: true };
  const deviceId = getDeviceId();
  const { appVersion } = await getClientSystemInfo();

  try {
    // 1. Check Global App Config (Kill Switch & Minimum Version)
    const { data: config, error: configErr } = await supabase
      .from('app_config')
      .select('is_killswitch_active, min_supported_version, killswitch_title, killswitch_title_ar, killswitch_message, killswitch_message_ar, download_url')
      .eq('id', 'global')
      .maybeSingle();

    if (!configErr && config) {
      if (config.is_killswitch_active) {
        log.warn('Global kill switch active on server', { config });
        return {
          allowed: false,
          blockType: 'killswitch',
          title: config.killswitch_title || 'App Temporarily Unavailable',
          titleAr: config.killswitch_title_ar || 'التطبيق غير متاح مؤقتًا',
          message: config.killswitch_message || 'Sadda is currently undergoing maintenance. Please check back shortly.',
          messageAr: config.killswitch_message_ar || 'يخضع تطبيق صدى للصيانة حاليًا. يرجى المحاولة لاحقًا.',
          downloadUrl: config.download_url || (SADDA_WEB_URL ? `${SADDA_WEB_URL}/download` : undefined),
        };
      }

      if (config.min_supported_version && compareSemver(appVersion, config.min_supported_version) < 0) {
        log.warn('App version outdated below minimum requirement', { appVersion, min: config.min_supported_version });
        return {
          allowed: false,
          blockType: 'outdated_version',
          title: 'Update Required',
          titleAr: 'تحديث مطلوب',
          message: `Your version of Sadda (v${appVersion}) is no longer supported. Please update to version ${config.min_supported_version} or newer to continue.`,
          messageAr: `الإصدار الحالي (v${appVersion}) لم يعد مدعومًا. يرجى التحديث إلى الإصدار ${config.min_supported_version} أو أحدث للمتابعة.`,
          downloadUrl: config.download_url || (SADDA_WEB_URL ? `${SADDA_WEB_URL}/download` : undefined),
        };
      }
    }

    // 2. Check Banned Entities (Target: device_id, user_id, email, all)
    //
    // SECURITY: this used to download the ENTIRE ban list to the client and
    // filter it locally, which meant `banned_entities` had to be publicly
    // readable — leaking every banned email and device id. The server now
    // answers only for the identifiers this client actually presents.
    const { data: banRows, error: banErr } = await supabase.rpc('check_access_status', {
      p_device_id: deviceId,
      p_user_id: user?.id ?? null,
      p_email: user?.email ?? null,
    });

    if (!banErr && Array.isArray(banRows) && banRows.length > 0) {
      const activeBan = banRows[0];
      log.warn('Client or user access is revoked by administrator', { activeBan });
      return {
        allowed: false,
        blockType: 'banned',
        title: 'Access Suspended',
        titleAr: 'تم تعليق الوصول',
        message: activeBan.reason || 'Your access to Sadda has been suspended by administration.',
        messageAr: activeBan.reason_ar || 'تم تعليق إمكانية وصولك إلى تطبيق صدى من قبل الإدارة.',
      };
    }

    // Cache successful access check timestamp
    return { allowed: true };
  } catch (err) {
    // Offline resilience: unreachable network must never brick the app —
    // but only network failures fail open. Anything else (misconfig, RLS
    // regression, unexpected payload) fails closed so a broken gate can't
    // silently permit a revoked client.
    if (isNetworkError(err)) {
      log.warn('App access verification unreachable (offline?); permitting execution', err);
      return { allowed: true };
    }
    log.error('App access verification failed unexpectedly; blocking execution', err);
    return {
      allowed: false,
      blockType: 'killswitch',
      title: 'Access Check Failed',
      titleAr: 'تعذر التحقق من الوصول',
      message: 'Sadda could not verify access. Please check your connection and restart the app.',
      messageAr: 'تعذر على تطبيق صدى التحقق من الوصول. يرجى التحقق من الاتصال وإعادة تشغيل التطبيق.',
    };
  }
}

/** True for transport-level failures (offline, DNS, refused) — never for app errors. */
function isNetworkError(err: unknown): boolean {
  try {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  } catch { /* ignore */ }
  if (err instanceof TypeError) return true;
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /failed to fetch|networkerror|network request failed|load failed|offline|econn|enotfound|timeout/i.test(msg);
}

/**
 * Submits a bug report directly to the Supabase database.
 */
export async function submitBugReport(input: BugReportInput): Promise<{ success: boolean; reportId?: string; error?: string }> {
  const sysInfo = await getClientSystemInfo();

  try {
    log.info('Submitting bug report to Supabase', {
      where: input.whereItHappened,
      user: input.username,
      version: sysInfo.appVersion,
    });

    const reportPayload = {
      what_happened: input.whatHappened.trim(),
      where_it_happened: input.whereItHappened.trim(),
      expected_behaviour: input.expectedBehaviour.trim(),
      user_id: input.userId || null,
      username: input.username || null,
      email: input.email || null,
      app_version: sysInfo.appVersion,
      os: sysInfo.os,
      device_id: sysInfo.deviceId,
      language: input.language || 'en',
      logs: [],
      status: 'open',
      created_at: new Date().toISOString(),
    };

    // NOTE: no `.select()` here on purpose. Guest reports (user_id = null) have
    // no SELECT policy that can read the row back, so asking PostgREST to return
    // it made a *successful* insert look like a failure. The row is the record;
    // the local reference id is just for the UI.
    const { error } = await supabase.from('bug_reports').insert(reportPayload);

    if (error) {
      log.error('Supabase bug report insert failed', error);
      const lang = input.language || 'en';
      if (/rate_limited/i.test(error.message || '')) {
        return { success: false, error: lang === 'ar' ? 'لقد أرسلت تقريرًا للتو. حاول مجددًا بعد دقيقة.' : 'You just sent a report. Try again in a minute.' };
      }
      // Never surface raw PostgREST text (relation/RLS/policy details).
      return { success: false, error: lang === 'ar' ? 'تعذّر إرسال التقرير. يرجى التحقق من اتصالك والمحاولة لاحقًا.' : 'Failed to submit report. Please check your connection and try again.' };
    }

    const localRef = `local-${Date.now().toString(36)}`;
    log.info('Bug report successfully created in Supabase', { reportId: localRef });
    return { success: true, reportId: localRef };
  } catch (err) {
    log.error('Unexpected error while submitting bug report', err);
    const lang = input.language || 'en';
    return { success: false, error: lang === 'ar' ? 'تعذّر إرسال التقرير. يرجى التحقق من اتصالك والمحاولة لاحقًا.' : 'Failed to submit report. Please check your connection and try again.' };
  }
}
