import React, { useCallback, useEffect, useState } from 'react';
import type { Language } from '../../../types';
import { SettingsSelect } from './SettingsControls';
import { Button } from '@pikoloo/darwin-ui';
import {
  PLAYBACK_SPEEDS,
  getOutputDeviceId,
  getPlaybackSpeed,
  listOutputDevices,
  requestDeviceAccess,
  setOutputDevice,
  setPlaybackSpeed,
  supportsOutputSelection,
  type OutputDevice,
} from '../../../services/audio/outputPrefs';

/**
 * Playback speed + audio output device rows for Settings → Playback
 * (Spotify `setSpeed` / `AudioOutputDevicesAPI` parity).
 */
export const PlaybackOutputSettings: React.FC<{ language: Language }> = ({ language }) => {
  const ar = language === 'ar';
  const [speed, setSpeed] = useState(() => getPlaybackSpeed());
  const [deviceId, setDeviceId] = useState(() => getOutputDeviceId());
  const [devices, setDevices] = useState<OutputDevice[]>([]);
  const [labelsHidden, setLabelsHidden] = useState(false);
  const [deviceError, setDeviceError] = useState(false);
  const supported = supportsOutputSelection();

  const refresh = useCallback(async () => {
    if (!supported) return;
    try {
      const res = await listOutputDevices();
      setDevices(res.devices);
      setLabelsHidden(res.labelsHidden);
    } catch {
      setDevices([]);
    }
  }, [supported]);

  useEffect(() => {
    if (!supported) return;
    void refresh();
    const md = navigator.mediaDevices;
    md.addEventListener?.('devicechange', refresh);
    return () => md.removeEventListener?.('devicechange', refresh);
  }, [refresh, supported]);

  const onPickDevice = async (id: string) => {
    setDeviceId(id);
    setDeviceError(!(await setOutputDevice(id)));
  };

  const onAllow = async () => {
    if (await requestDeviceAccess()) await refresh();
  };

  const savedMissing = !!deviceId && !devices.some((d) => d.id === deviceId);

  return (
    <>
      <div className="panel-header">
        <div>
          <h3 className="font-medium text-sm">{ar ? 'سرعة التشغيل' : 'Playback speed'}</h3>
          <p className="text-xs text-ink-muted mt-0.5">
            {ar ? 'مع الحفاظ على طبقة الصوت' : 'Pitch is preserved'}
          </p>
        </div>
        <SettingsSelect
          aria-label={ar ? 'سرعة التشغيل' : 'Playback speed'}
          value={String(speed)}
          onChange={(e) => setSpeed(setPlaybackSpeed(parseFloat(e.target.value)))}
          className="max-w-[14rem]"
        >
          {PLAYBACK_SPEEDS.map((v) => (
            <option key={v} value={String(v)}>{v === 1 ? (ar ? 'عادية (1×)' : 'Normal (1×)') : `${v}×`}</option>
          ))}
        </SettingsSelect>
      </div>
      {supported && (
        <div className="panel-header">
          <div>
            <h3 className="font-medium text-sm">{ar ? 'جهاز إخراج الصوت' : 'Audio output'}</h3>
            <p className="text-xs text-ink-muted mt-0.5">
              {deviceError
                ? (ar ? 'تعذّر استخدام هذا الجهاز؛ يتم التشغيل على الجهاز الافتراضي' : "Couldn't use that device; playing on the system default")
                : labelsHidden
                  ? (ar ? 'اسمح لـ Sadda بعرض أجهزة الصوت لاختيار مكبر أو سماعة' : 'Allow Sadda to list audio devices to pick speakers or headphones')
                  : (ar ? 'السماعات أو الخرج الذي يُشغَّل عليه Sadda' : 'Speakers or headphones Sadda plays through')}
            </p>
          </div>
          {labelsHidden ? (
            <Button
              type="button"
              onClick={onAllow}
              variant="secondary"
              size="sm"
            >
              {ar ? 'عرض الأجهزة' : 'Show devices'}
            </Button>
          ) : (
            <SettingsSelect
              aria-label={ar ? 'جهاز إخراج الصوت' : 'Audio output'}
              value={deviceId}
              onChange={(e) => void onPickDevice(e.target.value)}
              className="max-w-[14rem]"
            >
              <option value="">{ar ? 'الافتراضي للنظام' : 'System default'}</option>
              {savedMissing && (
                <option value={deviceId}>{ar ? 'جهاز غير متصل' : 'Disconnected device'}</option>
              )}
              {devices.map((d) => (
                <option key={d.id} value={d.id}>{d.label}</option>
              ))}
            </SettingsSelect>
          )}
        </div>
      )}
    </>
  );
};
