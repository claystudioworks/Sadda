/**
 * Playback speed + audio output device — Sadda's counterparts of Spotify's
 * `PlayerAPI.setSpeed` and `AudioOutputDevicesAPI`.
 *
 * Preferences persist in localStorage and are applied to every registered
 * media element (the main player, crossfade shadows) and, when the WebAudio
 * DSP chain is active, to its AudioContext — with the EQ on, sound leaves
 * through the context, so the context's sink is the one that matters.
 *
 * Chromium/WebView2 only reveals output device ids and names once the page
 * holds audio-capture permission, so listing can report `labelsHidden` and
 * `requestDeviceAccess()` asks once (the microphone stream is stopped at once).
 */
import { createLogger } from '../../utils/logger';

const log = createLogger('AudioOutput');

export const PLAYBACK_SPEED_KEY = 'sadda_playback_speed';
export const OUTPUT_DEVICE_KEY = 'sadda_audio_output_device';
export const PLAYBACK_SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] as const;

type SinkCapable = { setSinkId?: (id: string) => Promise<void> };

const elements = new Set<HTMLMediaElement>();
let audioContext: (AudioContext & SinkCapable) | null = null;

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* storage unavailable */
  }
}

/** Clamp to a supported speed; anything invalid becomes 1×. */
export function normalizeSpeed(value: unknown): number {
  const n = typeof value === 'number' ? value : parseFloat(String(value));
  if (!Number.isFinite(n)) return 1;
  return (PLAYBACK_SPEEDS as readonly number[]).includes(n) ? n : 1;
}

export function getPlaybackSpeed(): number {
  return normalizeSpeed(read(PLAYBACK_SPEED_KEY));
}

/** '' means the system default output. */
export function getOutputDeviceId(): string {
  return read(OUTPUT_DEVICE_KEY) || '';
}

function applySpeed(el: HTMLMediaElement, speed: number): void {
  try {
    el.defaultPlaybackRate = speed; // survives src changes (load resets playbackRate to this)
    el.playbackRate = speed;
    (el as HTMLMediaElement & { preservesPitch?: boolean }).preservesPitch = true;
  } catch (err) {
    log.debug('Could not apply playback speed', err);
  }
}

async function applySink(target: SinkCapable, deviceId: string): Promise<boolean> {
  if (typeof target.setSinkId !== 'function') return false;
  try {
    await target.setSinkId(deviceId);
    return true;
  } catch (err) {
    // Device unplugged or id no longer valid: stay on (or fall back to) default.
    log.warn('Could not switch audio output; using the system default', err);
    try {
      await target.setSinkId('');
    } catch {
      /* already on default */
    }
    return false;
  }
}

/** Apply the saved speed and output device to one element (e.g. a crossfade shadow). */
export function applyOutputPrefs(el: HTMLMediaElement): void {
  applySpeed(el, getPlaybackSpeed());
  const deviceId = getOutputDeviceId();
  if (deviceId) void applySink(el as unknown as SinkCapable, deviceId);
}

/** Track an element for future preference changes. Returns an unregister fn. */
export function registerMediaElement(el: HTMLMediaElement): () => void {
  elements.add(el);
  applyOutputPrefs(el);
  return () => {
    elements.delete(el);
  };
}

/** The DSP chain's context; its sink decides where EQ'd audio plays. */
export function registerAudioContext(ctx: AudioContext): void {
  audioContext = ctx as AudioContext & SinkCapable;
  const deviceId = getOutputDeviceId();
  if (deviceId) void applySink(audioContext, deviceId);
}

export function setPlaybackSpeed(speed: number): number {
  const next = normalizeSpeed(speed);
  write(PLAYBACK_SPEED_KEY, next === 1 ? null : String(next));
  elements.forEach((el) => applySpeed(el, next));
  log.info('Playback speed set', { speed: next });
  return next;
}

/** Switch output for everything playing. Resolves false if the device was rejected. */
export async function setOutputDevice(deviceId: string): Promise<boolean> {
  write(OUTPUT_DEVICE_KEY, deviceId || null);
  const targets: SinkCapable[] = [...elements] as unknown as SinkCapable[];
  if (audioContext) targets.push(audioContext);
  const results = await Promise.all(targets.map((t) => applySink(t, deviceId)));
  log.info('Audio output set', { deviceId: deviceId ? 'custom' : 'default' });
  return results.every(Boolean) || targets.length === 0;
}

export function supportsOutputSelection(): boolean {
  return typeof HTMLMediaElement !== 'undefined'
    && 'setSinkId' in HTMLMediaElement.prototype
    && typeof navigator !== 'undefined'
    && !!navigator.mediaDevices?.enumerateDevices;
}

export interface OutputDevice {
  id: string;
  label: string;
}

/** Output devices other than the default; `labelsHidden` when permission is still needed. */
export async function listOutputDevices(): Promise<{ devices: OutputDevice[]; labelsHidden: boolean }> {
  if (!supportsOutputSelection()) return { devices: [], labelsHidden: false };
  const all = await navigator.mediaDevices.enumerateDevices();
  const outputs = all.filter((d) => d.kind === 'audiooutput');
  const labelsHidden = outputs.length === 0 || outputs.every((d) => !d.label || !d.deviceId);
  const devices = outputs
    .filter((d) => d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications')
    .map((d, i) => ({ id: d.deviceId, label: d.label || `Output ${i + 1}` }));
  return { devices, labelsHidden };
}

/** One-time, user-initiated permission so device names become visible. */
export async function requestDeviceAccess(): Promise<boolean> {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((t) => t.stop());
    return true;
  } catch (err) {
    log.warn('Audio device access was not granted', err);
    return false;
  }
}

/** Test-only reset. */
export function resetOutputPrefsForTests(): void {
  elements.clear();
  audioContext = null;
}
