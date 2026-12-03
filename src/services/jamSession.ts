const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CONNECT_TIMEOUT_MS = 4000;
const HOST_POLL_MS = 250;
const SYNC_DELAY_MS = 500;

export function generateJoinCode(random = Math.random): string {
  const part = () => Array.from({ length: 3 }, () => CODE_CHARS[Math.floor(random() * CODE_CHARS.length)]).join('');
  return `${part()}-${part()}`;
}

export function parseJoinCode(raw: string): { valid: boolean; code: string | null } {
  const code = (raw || '').trim().toUpperCase().replace(/\s+/g, '');
  return /^[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}$/.test(code)
    ? { valid: true, code }
    : { valid: false, code: null };
}

export function jamChannelName(code: string): string {
  return `sadda_jam_${code.replace('-', '').toLowerCase()}`;
}

export interface JamParticipant {
  id: string;
  name: string;
  avatar: string;
  isHost: boolean;
  joinedAt: number;
}

type Presence = Record<string, Array<Partial<JamParticipant>>>;

export function jamParticipants(state: Presence, fallbackAvatar: string, now = Date.now()): JamParticipant[] {
  return Object.entries(state).flatMap(([id, entries]) => {
    const p = entries[0];
    return p ? [{ id, name: p.name || 'Anonymous Listener', avatar: p.avatar || fallbackAvatar,
      isHost: p.isHost === true, joinedAt: p.joinedAt || now }] : [];
  }).sort((a, b) => Number(b.isHost) - Number(a.isHost));
}

type Status = 'SUBSCRIBED' | 'CLOSED' | 'CHANNEL_ERROR' | 'TIMED_OUT';

interface SessionTransport {
  subscribe(listener: (status: Status) => void): void;
  track(participant: JamParticipant): Promise<unknown>;
  presence(): Presence;
  close(): void;
}

interface SessionOptions {
  asHost: boolean;
  participant(): JamParticipant;
  transport: SessionTransport;
  onReady(mode: 'realtime' | 'local'): void;
  onSyncRequest(): void;
  onEnd(): void;
  onTrackError(error: unknown): void;
}

/** Owns one session attempt. The caller supplies transport and side effects, not UI. */
export function createJamSession(options: SessionOptions) {
  const { asHost, transport } = options;
  let phase: 'idle' | 'connecting' | 'tracking' | 'realtime' | 'local' | 'closed' = 'idle';
  let settle: (success: boolean) => void;
  const ready = new Promise<boolean>((resolve) => { settle = resolve; });
  let connectTimer: ReturnType<typeof setTimeout>;
  let pollTimer: ReturnType<typeof setTimeout>;
  let syncTimer: ReturnType<typeof setTimeout>;
  let hostIds = new Set<string>();
  let transportClosed = false;

  function closeTransport() {
    if (transportClosed) return;
    transportClosed = true;
    transport.close();
  }

  function close() {
    if (phase === 'closed') return;
    phase = 'closed';
    hostIds.clear();
    clearTimeout(connectTimer);
    clearTimeout(pollTimer);
    clearTimeout(syncTimer);
    settle(false);
    closeTransport();
  }

  function fallback() {
    if (phase !== 'connecting' && phase !== 'tracking') return;
    if (!asHost) { close(); return; }
    phase = 'local';
    clearTimeout(connectTimer);
    clearTimeout(pollTimer);
    closeTransport();
    options.onReady('local');
    settle(true);
  }

  function requestSync() {
    clearTimeout(syncTimer);
    if (!asHost) syncTimer = setTimeout(() => options.onSyncRequest(), SYNC_DELAY_MS);
  }

  function markReady() {
    phase = 'realtime';
    clearTimeout(connectTimer);
    options.onReady('realtime');
    requestSync();
    settle(true);
  }

  function rememberHosts(state: Presence) {
    hostIds = new Set(Object.entries(state)
      .filter(([, entries]) => entries.some((p) => p?.isHost === true))
      .map(([id]) => id));
  }

  function waitForHost() {
    rememberHosts(transport.presence());
    if (hostIds.size) markReady();
    else pollTimer = setTimeout(waitForHost, HOST_POLL_MS);
  }

  async function onStatus(status: Status) {
    if (status !== 'SUBSCRIBED') { fallback(); return; }
    const reconnecting = phase === 'realtime';
    if (!reconnecting && phase !== 'connecting') return;
    if (!reconnecting) phase = 'tracking';
    try { await transport.track(options.participant()); }
    catch (error) { options.onTrackError(error); }
    if (reconnecting) {
      if (phase === 'realtime') requestSync();
    } else if (phase === 'tracking') {
      if (asHost) markReady();
      else waitForHost();
    }
  }

  return {
    open() {
      if (phase === 'idle') {
        phase = 'connecting';
        connectTimer = setTimeout(fallback, CONNECT_TIMEOUT_MS);
        transport.subscribe(onStatus);
      }
      return ready;
    },
    close,
    presenceChanged(state: Presence) {
      if (phase !== 'tracking' && phase !== 'realtime') return;
      rememberHosts(state);
      if (phase === 'realtime' && !asHost && !hostIds.size) {
        close();
        options.onEnd();
      }
    },
    endFrom(senderId: string): boolean {
      if (phase !== 'realtime' || asHost || !hostIds.has(senderId)) return false;
      close();
      options.onEnd();
      return true;
    },
  };
}
