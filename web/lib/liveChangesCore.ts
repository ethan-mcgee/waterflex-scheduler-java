/*
 * Live updates: how a change in the portal database reaches the open pages. Database triggers announce each change on
 * the channel `portal_change` as "<schema>|<client>|<topic>" (migration 20261221120000_portal_live_changes); one
 * listener per server process passes it to that client's open streams (lib/liveChanges.ts, app/api/live), and each page
 * checks its version and reloads only when it moved (app/portal/LiveChanges.tsx). A hint carries no data, so a lost or
 * extra one never shows anything wrong; a slow timer on the page is the safety net.
 *
 * Pure rules and the listener hub, with its connection and timers passed in so they can be tested without a database.
 */

import { z } from "zod";

/** The database channel the triggers notify on. */
export const LIVE_CHANNEL = "portal_change";

/**
 * What changed, as the triggers of migrations 20261221120000_portal_live_changes and 20261222120000_portal_live_version
 * name it: `schedule` (technicians, a technician-day's stamp, jobs, recurring series), `overnight` (runs, the days they plan and
 * record, daily plans), `roster` (a technician and their photo, qualifications, depots, availability and shift overrides),
 * `time_off` (requests, their intervals and analysis reports), `branches` (dealerships, depots and their policies), `settings` (optimizer settings, the overnight run time,
 * the lunch rule), `reason_codes` and `accounts`; and as 20261222130000_customers adds: `customers` (what the portal keeps
 * about an account: its remark and corrected contact details, tasks and activity log); and as
 * 20261222170000_recurring_templates adds: `outreach` (recurring templates; and with
 * 20261222180000_recurring_outreach, outreach to recurring customers and reservations); and as
 * 20261222190000_portal_feedback adds: `feedback` (what was sent from the Help Center).
 */
export const LIVE_TOPICS = ["schedule", "overnight", "roster", "time_off", "branches", "settings", "reason_codes", "accounts", "customers", "outreach", "feedback"] as const;
export const liveTopic = z.enum(LIVE_TOPICS);
export type LiveTopic = z.infer<typeof liveTopic>;

export interface LiveChange { schema: string; clientId: string; topic: LiveTopic }

/** Reads a notification's payload; null for one that is not "<schema>|<client>|<topic>" with a known topic. */
export function parseLiveChange(payload: string): LiveChange | null {
  const parts = payload.split("|");
  if (parts.length !== 3) return null;
  const [schema, clientId, topic] = parts;
  if (schema === undefined || clientId === undefined || topic === undefined || schema === "" || clientId === "") return null;
  const known = liveTopic.safeParse(topic);
  return known.success ? { schema, clientId, topic: known.data } : null;
}

/** The schema a connection's notifications come from: the URL's `?schema=`, else Postgres's default. */
export function listenedSchema(schema: string | null): string {
  return schema ?? "public";
}

/** How often a page checks its version without a hint: rarely while the stream is live, as before it when it is not. */
export const CHECK_CONNECTED_MS = 60_000;
export const CHECK_DISCONNECTED_MS = 20_000;
export function checkEveryMs(connected: boolean): number {
  return connected ? CHECK_CONNECTED_MS : CHECK_DISCONNECTED_MS;
}

/** How long a stream gathers hints before sending them, so one burst of commits sends each topic once. */
export const COALESCE_MS = 250;
/** How often an idle stream sends a comment, so neither end nor anything between closes it as dead. */
export const KEEPALIVE_MS = 25_000;
/** How long the browser waits before reconnecting a dropped stream. */
export const STREAM_RETRY_MS = 3_000;

/** One server-sent event. Neither the name nor the data may hold a line break, as it would end the field. */
export function sseEvent(name: string, data: string): string {
  if (/[\r\n]/.test(name) || /[\r\n]/.test(data)) throw new Error("A server-sent event field cannot hold a line break");
  return `event: ${name}\ndata: ${data}\n\n`;
}
export const SSE_KEEPALIVE = ": keep-alive\n\n";
export const SSE_RETRY = `retry: ${STREAM_RETRY_MS}\n\n`;

/** The delay before the listener's next attempt to reconnect: one second, doubling, at most thirty. */
export function reconnectDelayMs(attempt: number): number {
  if (!Number.isInteger(attempt) || attempt < 0) throw new Error(`Not a reconnect attempt: ${attempt}`);
  return Math.min(30_000, 1_000 * 2 ** Math.min(attempt, 5));
}

/** Timers, passed in so tests can run them by hand. A handle is what `set` returned. */
export interface Timers<Handle = ReturnType<typeof setTimeout>> {
  set(callback: () => void, ms: number): Handle;
  clear(handle: Handle): void;
}
export const realTimers: Timers = {
  set: (callback, ms) => setTimeout(callback, ms),
  clear: handle => clearTimeout(handle),
};

/**
 * Gathers topics for `delayMs`, then sends each once, in the order first seen. `stop` drops what is gathered.
 */
export function coalescer<Handle>(delayMs: number, send: (topics: LiveTopic[]) => void, timers: Timers<Handle>) {
  const pending = new Set<LiveTopic>();
  let handle: Handle | null = null;
  return {
    add(topic: LiveTopic) {
      pending.add(topic);
      if (handle !== null) return;
      handle = timers.set(() => {
        handle = null;
        const topics = [...pending];
        pending.clear();
        if (topics.length > 0) send(topics);
      }, delayMs);
    },
    stop() {
      if (handle !== null) timers.clear(handle);
      handle = null;
      pending.clear();
    },
  };
}

/** What a stream's subscriber hears: the listener is (again) connected, so hints sent meanwhile may be lost; or a hint. */
export type LiveEvent = { kind: "ready" } | { kind: "change"; topic: LiveTopic };
export type LiveListener = (event: LiveEvent) => void;

/** The part of a pg client the hub uses (lib/liveChanges.ts adapts one). */
export interface ListenConnection {
  connect(): Promise<unknown>;
  query(sql: string): Promise<unknown>;
  onNotification(listener: (message: { channel: string; payload?: string }) => void): void;
  onError(listener: (error: Error) => void): void;
  onEnd(listener: () => void): void;
  end(): Promise<unknown>;
}

/**
 * One listening connection for a server process, shared by every open stream. It connects on the first subscriber,
 * keeps the connection for later ones, reconnects with backoff when it drops, and tells every subscriber `ready` on each
 * connect, since hints sent while it was down are lost and each page must check again. Hints from another schema, and
 * a client's hints for any other client's subscribers, are not passed on.
 */
export class LiveHub<Handle = ReturnType<typeof setTimeout>> {
  private readonly subscribers = new Map<string, Set<LiveListener>>();
  private connection: ListenConnection | null = null;
  private connected = false;
  private starting = false;
  private attempt = 0;
  private retry: Handle | null = null;

  constructor(
    private readonly open: () => ListenConnection,
    private readonly schema: string,
    private readonly timers: Timers<Handle>,
    private readonly log: (message: string, error: unknown) => void = (message, error) => console.error(message, error),
  ) {}

  /** Adds a client's listener; it hears `ready` at once if the hub is already connected. Returns the unsubscribe. */
  subscribe(clientId: string, listener: LiveListener): () => void {
    const set = this.subscribers.get(clientId) ?? new Set<LiveListener>();
    set.add(listener);
    this.subscribers.set(clientId, set);
    if (this.connected) listener({ kind: "ready" });
    else this.start();
    return () => {
      const current = this.subscribers.get(clientId);
      if (current === undefined) return;
      current.delete(listener);
      if (current.size === 0) this.subscribers.delete(clientId);
    };
  }

  /** Whether the listening connection is up. */
  isConnected(): boolean {
    return this.connected;
  }

  private start() {
    if (this.connection !== null || this.starting || this.retry !== null) return;
    this.starting = true;
    const connection = this.open();
    let settled = false;
    const dropped = (error: unknown) => {
      if (settled) return;
      settled = true;
      this.log("Live changes listener dropped; reconnecting", error);
      if (this.connection === connection) this.connection = null;
      this.connected = false;
      this.starting = false;
      void connection.end().catch(() => undefined);
      const delay = reconnectDelayMs(this.attempt);
      this.attempt += 1;
      this.retry = this.timers.set(() => { this.retry = null; this.start(); }, delay);
    };
    connection.onError(dropped);
    connection.onEnd(() => dropped(new Error("The listening connection ended")));
    connection.onNotification(message => {
      if (message.channel !== LIVE_CHANNEL || message.payload === undefined) return;
      // NOTIFY reaches every listener on the database, so another schema's changes arrive too (a test schema, or a
      // build with topics this one does not know). They are not this portal's, so they are ignored before reading.
      if (message.payload.split("|", 1)[0] !== this.schema) return;
      const change = parseLiveChange(message.payload);
      if (change === null) { this.log("Live change payload not understood", message.payload); return; }
      for (const listener of [...(this.subscribers.get(change.clientId) ?? [])]) listener({ kind: "change", topic: change.topic });
    });
    connection.connect()
      .then(() => connection.query(`LISTEN ${LIVE_CHANNEL}`))
      .then(() => {
        if (settled) return;
        this.connection = connection;
        this.connected = true;
        this.starting = false;
        this.attempt = 0;
        for (const listeners of [...this.subscribers.values()]) for (const listener of [...listeners]) listener({ kind: "ready" });
      })
      .catch(dropped);
  }
}
