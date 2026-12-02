/**
 * In-process mock of Supabase Realtime for the Jam regression suite.
 *
 * Same idea as mock-tauri.js for IPC: nothing here is product code. It sits
 * next to the Tauri mock and replaces the cloud backend at the transport
 * level, so the suite needs no real Supabase project, URL or key.
 *
 *  - WebSocket: `page.routeWebSocket()` swallows the realtime socket of every
 *    client and talks the Phoenix channel protocol (vsn 2.0.0, what
 *    @supabase/realtime-js speaks) to a shared RealtimeHub that lives in the
 *    Node test process. Two independent browser contexts (host + guest) are
 *    therefore wired together exactly like two machines on one channel:
 *    broadcast fan-out, presence_state / presence_diff, heartbeats, leave.
 *  - HTTP: REST/auth calls to the fake project URL are answered locally and
 *    recorded, so a test can assert that a code path made NO network call.
 *
 * Wire format (from @supabase/realtime-js serializer.js):
 *   client -> server: JSON text `[join_ref, ref, topic, event, payload]`, or a
 *                     binary "user broadcast push" frame (kind 3) for broadcasts
 *   server -> client: JSON text `[join_ref, ref, topic, event, payload]`
 */
import type { BrowserContext, Page, Route, WebSocketRoute } from '@playwright/test';

/** Fake project. `.test` never resolves, so nothing can leak to a real host. */
export const MOCK_SUPABASE_URL = 'https://jam-mock.supabase.test';
export const MOCK_SUPABASE_KEY = 'sb_publishable_jam_mock_playwright_only';

type Json = Record<string, unknown>;
type PresenceMeta = Json & { phx_ref: string };

interface Member {
  ws: WebSocketRoute;
  client: string;
  joinRef: string | null;
  key: string;
  /** Mirrors config.broadcast.self from phx_join. */
  receiveOwn: boolean;
}

interface Topic {
  members: Map<WebSocketRoute, Member>;
  /** presence key -> metas */
  presence: Map<string, PresenceMeta[]>;
}

export interface RecordedBroadcast {
  from: string;
  topic: string;
  event: string;
  payload: Json;
}

export class RealtimeHub {
  private topics = new Map<string, Topic>();
  private refCounter = 0;
  private sockets = new Map<WebSocketRoute, { client: string; topics: Set<string> }>();
  /** Every websocket opened, per client label. */
  readonly socketsOpened = new Map<string, number>();
  /** Every HTTP request that reached the fake project, per client label. */
  readonly httpRequests: { client: string; method: string; url: string }[] = [];
  /** Every Jam broadcast the hub saw, in order. */
  readonly broadcasts: RecordedBroadcast[] = [];
  /** When true, phx_join is never acknowledged (project unreachable / hung). */
  blackhole = false;

  // ---------------------------------------------------------------- wiring

  /** Route a client's realtime socket and REST calls through this hub. */
  async attach(target: Page | BrowserContext, client: string): Promise<void> {
    this.socketsOpened.set(client, 0);
    await target.routeWebSocket(/\/realtime\/v1\/websocket/, (ws) => {
      this.socketsOpened.set(client, (this.socketsOpened.get(client) ?? 0) + 1);
      this.sockets.set(ws, { client, topics: new Set() });
      ws.onMessage((message) => this.onMessage(ws, client, message));
      ws.onClose(() => this.drop(ws));
    });
    await target.route(/\.supabase\.test\//, (route: Route) => {
      const req = route.request();
      this.httpRequests.push({ client, method: req.method(), url: req.url() });
      const body = req.url().includes('/rest/v1/') ? '[]' : '{}';
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body,
      });
    });
  }

  // -------------------------------------------------------------- queries

  /** Presence keys currently tracked on the topic for `channel` (e.g. "jam:ABC-123"). */
  presenceKeys(channel: string): string[] {
    return [...(this.topics.get(`realtime:${channel}`)?.presence.keys() ?? [])];
  }

  /** Number of live members subscribed to `channel`. */
  memberCount(channel: string): number {
    return this.topics.get(`realtime:${channel}`)?.members.size ?? 0;
  }

  broadcastsOf(type: string, from?: string): RecordedBroadcast[] {
    return this.broadcasts.filter((b) => b.payload?.type === type && (from === undefined || b.from === from));
  }

  /** Requests `client` made after the first `since` ones, minus the app's own background polling. */
  jamTrafficSince(client: string, since = 0): string[] {
    const background = /\/rest\/v1\/app_config|\/rpc\/check_access_status|\/auth\/v1\//;
    return this.httpRequests
      .filter((r) => r.client === client)
      .slice(since)
      .map((r) => `${r.method} ${r.url}`)
      .filter((u) => !background.test(u));
  }

  httpCount(client: string): number {
    return this.httpRequests.filter((r) => r.client === client).length;
  }

  // ---------------------------------------------------------- fault injection

  /**
   * Simulate a client vanishing without any phx_leave or end_jam broadcast
   * (app closed / crashed / network gone): presence is dropped and the socket
   * is closed from the server side.
   */
  crash(client: string): void {
    for (const [ws, info] of [...this.sockets]) {
      if (info.client !== client) continue;
      this.drop(ws);
      try {
        ws.close({ code: 1006, reason: 'mock crash' });
      } catch {
        /* already closed */
      }
    }
  }

  // ------------------------------------------------------------ protocol

  private nextRef(): string {
    return `hub-${++this.refCounter}`;
  }

  private send(ws: WebSocketRoute, joinRef: string | null, ref: string | null, topic: string, event: string, payload: Json) {
    try {
      ws.send(JSON.stringify([joinRef, ref, topic, event, payload]));
    } catch {
      /* socket already gone */
    }
  }

  private reply(ws: WebSocketRoute, joinRef: string | null, ref: string | null, topic: string, response: Json = {}) {
    this.send(ws, joinRef, ref, topic, 'phx_reply', { status: 'ok', response });
  }

  private topicFor(name: string): Topic {
    let t = this.topics.get(name);
    if (!t) {
      t = { members: new Map(), presence: new Map() };
      this.topics.set(name, t);
    }
    return t;
  }

  private onMessage(ws: WebSocketRoute, client: string, message: string | Buffer) {
    if (typeof message !== 'string') {
      this.onBinaryBroadcast(ws, client, message);
      return;
    }
    let frame: unknown;
    try {
      frame = JSON.parse(message);
    } catch {
      return;
    }
    if (!Array.isArray(frame)) return;
    const [joinRef, ref, topic, event, payload] = frame as [string | null, string | null, string, string, Json];

    switch (event) {
      case 'heartbeat':
        this.reply(ws, null, ref, 'phoenix');
        return;
      case 'phx_join':
        this.onJoin(ws, client, joinRef, ref, topic, payload);
        return;
      case 'phx_leave':
        this.reply(ws, joinRef, ref, topic);
        this.leave(ws, topic);
        return;
      case 'presence':
        this.onPresence(ws, joinRef, ref, topic, payload);
        return;
      case 'broadcast':
        // Text-form broadcast (not produced by this client version, handled for completeness).
        this.fanOut(ws, client, topic, payload as Json);
        this.reply(ws, joinRef, ref, topic);
        return;
      default:
        // access_token and anything else: acknowledge, nothing to do.
        if (ref) this.reply(ws, joinRef, ref, topic);
    }
  }

  private onJoin(ws: WebSocketRoute, client: string, joinRef: string | null, ref: string | null, topic: string, payload: Json) {
    if (this.blackhole) return; // never answered -> client times out
    const config = ((payload?.config as Json | undefined) ?? {}) as Json;
    const presenceCfg = (config.presence as Json | undefined) ?? {};
    const broadcastCfg = (config.broadcast as Json | undefined) ?? {};
    const key = typeof presenceCfg.key === 'string' && presenceCfg.key ? presenceCfg.key : this.nextRef();
    const t = this.topicFor(topic);
    t.members.set(ws, { ws, client, joinRef, key, receiveOwn: broadcastCfg.self === true });
    this.sockets.get(ws)?.topics.add(topic);
    this.reply(ws, joinRef, ref, topic, { postgres_changes: [] });
    // Current presence snapshot, as Realtime does right after a join.
    const state: Json = {};
    for (const [k, metas] of t.presence) state[k] = { metas };
    this.send(ws, joinRef, null, topic, 'presence_state', state);
  }

  private onPresence(ws: WebSocketRoute, joinRef: string | null, ref: string | null, topic: string, payload: Json) {
    const t = this.topics.get(topic);
    const member = t?.members.get(ws);
    if (!t || !member) {
      if (ref) this.reply(ws, joinRef, ref, topic);
      return;
    }
    const kind = payload?.event;
    if (kind === 'track') {
      const meta: PresenceMeta = { ...((payload.payload as Json) ?? {}), phx_ref: this.nextRef() };
      const previous = t.presence.get(member.key) ?? [];
      t.presence.set(member.key, [meta]);
      this.diff(t, topic, { [member.key]: { metas: [meta] } }, previous.length ? { [member.key]: { metas: previous } } : {});
    } else if (kind === 'untrack') {
      const previous = t.presence.get(member.key);
      if (previous) {
        t.presence.delete(member.key);
        this.diff(t, topic, {}, { [member.key]: { metas: previous } });
      }
    }
    if (ref) this.reply(ws, joinRef, ref, topic);
  }

  private diff(t: Topic, topic: string, joins: Json, leaves: Json) {
    for (const m of t.members.values()) {
      this.send(m.ws, m.joinRef, null, topic, 'presence_diff', { joins, leaves });
    }
  }

  private onBinaryBroadcast(ws: WebSocketRoute, client: string, buf: Buffer) {
    // kind(1) joinRefLen refLen topicLen eventLen metaLen encoding | strings | payload
    if (buf[0] !== 3) return;
    const joinRefLen = buf[1];
    const refLen = buf[2];
    const topicLen = buf[3];
    const eventLen = buf[4];
    const metaLen = buf[5];
    const encoding = buf[6];
    let o = 7;
    const take = (n: number) => {
      const s = buf.subarray(o, o + n).toString('utf8');
      o += n;
      return s;
    };
    const joinRef = take(joinRefLen) || null;
    const ref = take(refLen) || null;
    const topic = take(topicLen);
    const event = take(eventLen);
    take(metaLen);
    const raw = buf.subarray(o);
    const payload: Json = encoding === 1 ? (JSON.parse(raw.toString('utf8') || '{}') as Json) : { binary: raw.length };
    this.fanOut(ws, client, topic, { type: 'broadcast', event, payload });
    if (ref) this.reply(ws, joinRef, ref, topic);
  }

  private fanOut(from: WebSocketRoute, client: string, topic: string, body: Json) {
    const t = this.topics.get(topic);
    if (!t || !t.members.has(from)) return; // not joined: Realtime drops it
    this.broadcasts.push({
      from: client,
      topic,
      event: String(body.event ?? ''),
      payload: (body.payload as Json) ?? {},
    });
    for (const m of t.members.values()) {
      if (m.ws === from && !t.members.get(from)?.receiveOwn) continue;
      this.send(m.ws, m.joinRef, null, topic, 'broadcast', body);
    }
  }

  private leave(ws: WebSocketRoute, topic: string) {
    const t = this.topics.get(topic);
    const member = t?.members.get(ws);
    if (!t || !member) return;
    t.members.delete(ws);
    this.sockets.get(ws)?.topics.delete(topic);
    const metas = t.presence.get(member.key);
    if (metas) {
      t.presence.delete(member.key);
      this.diff(t, topic, {}, { [member.key]: { metas } });
    }
    if (t.members.size === 0 && t.presence.size === 0) this.topics.delete(topic);
  }

  private drop(ws: WebSocketRoute) {
    const info = this.sockets.get(ws);
    if (!info) return;
    for (const topic of [...info.topics]) this.leave(ws, topic);
    this.sockets.delete(ws);
  }
}
