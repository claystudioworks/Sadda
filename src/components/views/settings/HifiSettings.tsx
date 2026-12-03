import { useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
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

type Quality = typeof QUALITY_TIERS[number]['id'];
const hifiKey = ['settings', 'hifi'] as const;

function normalizeEndpoint(value: string) {
  const url = value.trim();
  // Loopback overrides are legacy external sidecars. Blank selects the built-in server.
  for (const candidate of [url, `http://${url}`]) {
    try {
      if (['localhost', '127.0.0.1', '[::1]', '::1', '0.0.0.0'].includes(new URL(candidate).hostname)) return '';
    } catch { /* Try the next candidate. */ }
  }
  return url;
}

export function HifiSettings({ language }: { language: string }) {
  const urlId = useId();
  const labelId = useId();
  const qualityName = useId();
  const client = useQueryClient();
  const settings = useQuery({
    queryKey: hifiKey,
    queryFn: () => TauriBackendService.getAppSettings(['hifi_enabled', 'hifi_url', 'hifi_quality']),
    staleTime: 0,
    gcTime: 0,
  });
  const loaded = settings.data !== undefined;
  const hifiEnabled = settings.data?.hifi_enabled === 'true';
  const [urlDraft, setHifiUrl] = useState<string>();
  const [qualityDraft, setHifiQuality] = useState<Quality>();
  const hifiUrl = urlDraft ?? normalizeEndpoint(settings.data?.hifi_url ?? '');
  const hifiQuality = qualityDraft ?? QUALITY_TIERS.find(tier => tier.id === settings.data?.hifi_quality)?.id ?? 'LOSSLESS';
  const [hifiTestResult, setHifiTestResult] = useState<{ success: boolean; message: string } | null>(null);
  const [hifiSavedToast, setHifiSavedToast] = useState(false);
  const test = useMutation({ mutationFn: () => TauriBackendService.testHifiEndpoint(hifiUrl.trim()) });
  const isTestingHifi = test.isPending;
  const save = useMutation({
    mutationFn: async (toggle?: boolean) => {
      if (toggle !== undefined) {
        await TauriBackendService.saveAppSetting('hifi_enabled', String(toggle));
      } else {
        await TauriBackendService.saveAppSetting('hifi_url', normalizeEndpoint(hifiUrl));
        await TauriBackendService.saveAppSetting('hifi_quality', hifiQuality);
      }
      if (toggle ?? hifiEnabled) {
        await TauriBackendService.ensureHifiRunning().catch(error => log.warn('Starting Hi-Fi failed', error));
      }
    },
    onSuccess: async (_result, toggle) => {
      await client.invalidateQueries({ queryKey: hifiKey });
      if (toggle === undefined) {
        setHifiUrl(undefined);
        setHifiQuality(undefined);
        setHifiSavedToast(true);
      }
    },
    onError: error => log.warn('Saving Hi-Fi settings failed', error),
  });
  const saving = save.isPending;
  const settingsError = settings.isError || save.isError;

  const handleTestHifi = async () => {
    if (!hifiUrl.trim()) {
      setHifiTestResult({
        success: false,
        message: language === 'ar' ? 'يرجى إدخال عنوان URL للخدمة أولاً' : 'Please enter an endpoint URL first',
      });
      return;
    }
    setHifiTestResult(null);
    try {
      const res = await test.mutateAsync();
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
    }
  };
  const handleSaveHifi = () => {
    setHifiSavedToast(false);
    save.mutate(undefined);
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
          onChange={checked => save.mutate(checked)}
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
