import { useEffect, useId, useState } from 'react';
import { Badge, Button, Input, Switch } from '@pikoloo/darwin-ui';
import { createLogger } from '../../../utils/logger';
import { TauriBackendService } from '../../../utils/tauriBackend';

const log = createLogger('HifiSettings');

const QUALITY_TIERS = [
  { id: 'HI_RES_LOSSLESS', label: 'Hi-Res (24-bit)' },
  { id: 'LOSSLESS', label: 'Lossless (16-bit)' },
  { id: 'HIGH', label: 'High (320k AAC)' },
  { id: 'LOW', label: 'Low (96k AAC)' },
] as const;

export function HifiSettings({ language }: { language: string }) {
  const urlId = useId();
  const labelId = useId();
  const qualityName = useId();
  const [loaded, setLoaded] = useState(false);
  const [hifiEnabled, setHifiEnabled] = useState(false);
  const [hifiUrl, setHifiUrl] = useState('');
  const [hifiQuality, setHifiQuality] = useState<'HI_RES_LOSSLESS' | 'LOSSLESS' | 'HIGH' | 'LOW'>('LOSSLESS');
  const [isTestingHifi, setIsTestingHifi] = useState(false);
  const [hifiTestResult, setHifiTestResult] = useState<{ success: boolean; message: string } | null>(null);
  const [hifiSavedToast, setHifiSavedToast] = useState(false);
  const [saving, setSaving] = useState(false);
  const [settingsError, setSettingsError] = useState(false);
  useEffect(() => {
    let mounted = true;
    void TauriBackendService.getAppSettings(['hifi_enabled', 'hifi_url', 'hifi_quality']).then((vals) => {
      if (mounted) {
        const enabledVal = vals['hifi_enabled'] ?? null;
        const urlVal = vals['hifi_url'] ?? null;
        const qualityVal = vals['hifi_quality'] ?? null;
        if (enabledVal !== null) setHifiEnabled(enabledVal === 'true');
        // Loopback URLs are legacy overrides for an external sidecar users can't
        // be expected to run — show them as empty (= built-in server).
        // Prefix scheme if missing so "127.0.0.1:8787" is correctly detected (V6)
        const isLoopback = (u: string) => {
          const raw = u.trim();
          if (!raw) return false;
          const candidates = [raw, `http://${raw}`];
          for (const c of candidates) {
            try {
              const host = new URL(c).hostname.toLowerCase();
              if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1' || host === '0.0.0.0') return true;
            } catch { /* try next */ }
          }
          return false;
        };
        setHifiUrl(urlVal && urlVal.trim() && !isLoopback(urlVal) ? urlVal.trim() : '');
        if (qualityVal === 'HI_RES_LOSSLESS' || qualityVal === 'LOSSLESS' || qualityVal === 'HIGH' || qualityVal === 'LOW') setHifiQuality(qualityVal);
        setLoaded(true);
      }
    }).catch((error) => {
      log.warn('Loading Hi-Fi settings failed', error);
      if (mounted) setSettingsError(true);
    });
    return () => { mounted = false; };
  }, []);

  const handleTestHifi = async () => {
    if (!hifiUrl.trim()) {
      setHifiTestResult({
        success: false,
        message: language === 'ar' ? 'يرجى إدخال عنوان URL للخدمة أولاً' : 'Please enter an endpoint URL first',
      });
      return;
    }
    setIsTestingHifi(true);
    setHifiTestResult(null);
    try {
      const res = await TauriBackendService.testHifiEndpoint(hifiUrl.trim());
      if (res && res.ok) {
        setHifiTestResult({
          success: true,
          message: language === 'ar' ? 'تم الاتصال بالخادم بنجاح! المزود جاهز لبث FLAC' : 'Connection successful! Hi-Fi endpoint is active and ready.',
        });
      } else {
        setHifiTestResult({
          success: false,
          message: language === 'ar' ? 'فشل الاتصال بالخادم' : 'Failed to connect to Hi-Fi endpoint',
        });
      }
    } catch (e) {
      log.warn('Hi-Fi endpoint test failed', e);
      setHifiTestResult({
        success: false,
        message: language === 'ar' ? 'فشل الاتصال بالخادم' : 'Failed to connect to Hi-Fi endpoint',
      });
    } finally {
      setIsTestingHifi(false);
    }
  };
  const handleSaveHifi = async () => {
    setSaving(true);
    setSettingsError(false);
    setHifiSavedToast(false);
    try {
      // Persist loopback entries as empty so the embedded in-process Hi-Fi
      // server is used instead of an external sidecar.
      let urlToSave = hifiUrl.trim();
      if (urlToSave) {
        const candidates = [urlToSave, `http://${urlToSave}`];
        for (const c of candidates) {
          try {
            const host = new URL(c).hostname.toLowerCase();
            if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1' || host === '0.0.0.0') { urlToSave = ''; break; }
          } catch { /* try next */ }
        }
      }
      await TauriBackendService.saveAppSetting('hifi_url', urlToSave);
      await TauriBackendService.saveAppSetting('hifi_quality', hifiQuality);
      // Ensure embedded HiFi server is running — it's now always-on but this
      // guarantees it started even if the initial boot failed, so Save works instantly.
      if (hifiEnabled) {
        try {
          await TauriBackendService.ensureHifiRunning();
        } catch {}
      }
      setHifiSavedToast(true);
    } catch (error) {
      log.warn('Saving Hi-Fi settings failed', error);
      setSettingsError(true);
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="space-y-3 border-b border-tint pb-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-medium" id={labelId}>
            {language === 'ar' ? 'البث فائق الجودة' : 'Hi-Fi streaming'}
          </h2>
          <p className="text-xs text-ink-muted mt-1">{language === 'ar' ? 'صوت FLAC بدون فقدان، مع الرجوع إلى يوتيوب عند عدم توفره' : 'Lossless FLAC, with YouTube as fallback'}</p>
        </div>
        <Switch
          aria-labelledby={labelId}
          disabled={!loaded || saving}
          checked={hifiEnabled}
          onChange={(checked) => {
            setHifiEnabled(checked);
            setSaving(true);
            setSettingsError(false);
            void TauriBackendService.saveAppSetting('hifi_enabled', checked ? 'true' : 'false')
              .then(() => {
                if (checked) void TauriBackendService.ensureHifiRunning().catch((error) => log.warn('Starting Hi-Fi failed', error));
              })
              .catch((error) => {
                log.warn('Saving Hi-Fi toggle failed', error);
                setHifiEnabled(!checked);
                setSettingsError(true);
              })
              .finally(() => setSaving(false));
          }}
          glass
        />
      </div>

      {settingsError && (
        <p role="status" className="text-xs text-red-500">
          {language === 'ar'
            ? (loaded ? 'تعذر حفظ إعدادات Hi-Fi' : 'تعذر تحميل إعدادات Hi-Fi')
            : (loaded ? 'Could not save Hi-Fi settings' : 'Could not load Hi-Fi settings')}
        </p>
      )}

      {hifiEnabled && (
        <div className="space-y-3">
          {/* Proxy URL Input */}
          <div className="space-y-1.5">
            <label htmlFor={urlId} className="text-xs text-ink-muted">
              {language === 'ar' ? 'عنوان خادم Hi-Fi' : 'Hi-Fi proxy URL'}
            </label>
            <Input
              id={urlId}
              size="sm"
              value={hifiUrl}
              disabled={saving || isTestingHifi}
              onChange={(e) => { setHifiUrl(e.target.value); setHifiTestResult(null); setHifiSavedToast(false); }}
              placeholder={language === 'ar' ? 'الخادم المدمج' : 'Built-in server'}
              className="w-full text-xs"
            />
            <p className="text-2xs text-ink-muted">
              {language === 'ar'
                ? 'يدعم خوادم HiFi-API المخصصة و Cloudflare Workers متوافقة مع TIDAL API.'
                : 'Supports self-hosted HiFi-API instances and Cloudflare Workers compatible with Tidal.'}
            </p>
          </div>

          <fieldset disabled={saving} className="space-y-1">
            <legend className="text-xs text-ink-muted">
              {language === 'ar' ? 'جودة البث المفضلة' : 'Preferred audio quality'}
            </legend>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {QUALITY_TIERS.map(({ id, label }) => (
                <label key={id} className="cursor-pointer text-xs">
                  <input
                    type="radio"
                    name={qualityName}
                    checked={hifiQuality === id}
                    onChange={() => { setHifiQuality(id); setHifiSavedToast(false); }}
                    className="peer sr-only"
                  />
                  <span className="text-ink-muted peer-checked:text-link peer-checked:underline peer-focus-visible:outline">
                    {label}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          {hifiTestResult && (
            <p role="status" className={`text-xs ${hifiTestResult.success ? 'text-emerald-500' : 'text-red-500'}`}>
              {hifiTestResult.message}
            </p>
          )}

          {/* Actions */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={handleTestHifi}
              disabled={isTestingHifi || saving}
            >
              {isTestingHifi
                ? (language === 'ar' ? 'جاري الفحص...' : 'Testing...')
                : (language === 'ar' ? 'اختبار الاتصال' : 'Test Connection')}
            </Button>

            <div className="flex items-center gap-2">
              {hifiSavedToast && (
                <Badge variant="success" className="animate-slide-fade">
                  {language === 'ar' ? 'تم الحفظ' : 'Saved'}
                </Badge>
              )}
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={saving}
                onClick={handleSaveHifi}
              >
                {language === 'ar' ? 'حفظ الإعدادات' : 'Save settings'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
