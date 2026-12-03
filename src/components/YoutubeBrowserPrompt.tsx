import React from 'react';
import { Button } from '@pikoloo/darwin-ui';
import { invoke } from '@tauri-apps/api/core';
import { FrameModal as Modal } from './ui/FrameModal';

export type YoutubeBrowserChoice = { browser: string; remember: boolean };
type Pending = { resolve: (choice: YoutubeBrowserChoice | null) => void };
let pending: Pending | null = null;
const EVENT = 'sadda:youtube-cookie-prompt';

export function requestYoutubeBrowser(): Promise<YoutubeBrowserChoice | null> {
  if (pending) return Promise.resolve(null);
  return new Promise((resolve) => {
    pending = { resolve };
    window.dispatchEvent(new Event(EVENT));
  });
}

export const YoutubeBrowserPrompt: React.FC = () => {
  const [open, setOpen] = React.useState(false);
  const [browser, setBrowser] = React.useState('chrome');
  const [remember, setRemember] = React.useState(false);
  const [choosingBinary, setChoosingBinary] = React.useState(false);
  const [binaryStatus, setBinaryStatus] = React.useState('');
  const isMac = typeof navigator !== 'undefined' && /Macintosh|Mac OS X/i.test(navigator.userAgent);
  const isWindows = typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent);

  React.useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(EVENT, show);
    return () => window.removeEventListener(EVENT, show);
  }, []);

  const finish = (choice: YoutubeBrowserChoice | null) => {
    setOpen(false);
    const current = pending;
    pending = null;
    current?.resolve(choice);
  };

  const chooseBinary = async () => {
    setChoosingBinary(true);
    try {
      const version = await invoke<string | null>('choose_ytdlp_location');
      if (version) setBinaryStatus(`Selected yt-dlp ${version}. It will be used on retry.`);
    } catch {
      setBinaryStatus('Could not use that executable. Choose a working yt-dlp binary.');
    } finally {
      setChoosingBinary(false);
    }
  };

  return (
    <Modal isOpen={open} onClose={() => finish(null)} title="YouTube needs browser sign-in" size="sm" glass>
      <div className="space-y-4 pt-1">
        <p className="text-sm text-ink-muted">
          YouTube asked yt-dlp to confirm this request. Choose a browser where you are signed in to YouTube. Sadda passes the browser profile to yt-dlp; it does not copy or save your cookies. Using an account with yt-dlp may carry account risk.
        </p>
        <label className="block space-y-2 text-sm">
          <span>Browser</span>
          <select className="w-full rounded-xl bg-black/10 px-3 py-2 dark:bg-white/10" value={browser} onChange={(e) => setBrowser(e.target.value)}>
            <option value="chrome">Google Chrome</option>
            <option value="chromium">Chromium</option>
            <option value="edge">Microsoft Edge</option>
            <option value="firefox">Firefox</option>
            <option value="brave">Brave</option>
            <option value="opera">Opera</option>
            <option value="vivaldi">Vivaldi</option>
            {isMac && <option value="safari">Safari</option>}
          </select>
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
          Remember this browser (stores the choice only)
        </label>
        <div className="space-y-1">
          <button type="button" className="text-sm text-link underline underline-offset-2 disabled:opacity-50" disabled={choosingBinary} onClick={() => void chooseBinary()}>
            {isWindows ? 'Choose yt-dlp.exe location' : 'Choose yt-dlp location'}
          </button>
          {binaryStatus && <p className="text-xs text-ink-muted" role="status">{binaryStatus}</p>}
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => finish(null)}>Cancel</Button>
          <Button disabled={choosingBinary} onClick={() => finish({ browser, remember })}>Retry with browser</Button>
        </div>
      </div>
    </Modal>
  );
};
