"use client";

import { createContext, useContext, useEffect, useMemo, useRef, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { versionAnswer } from "@/lib/contracts";
import { checkEveryMs, liveTopic, type LiveTopic } from "@/lib/liveChangesCore";

/**
 * Live updates in the browser (see lib/liveChangesCore.ts). The frame holds one stream of change hints from
 * /api/live while the tab is in view, shared by every part of the page, and closes it while the tab is hidden: a
 * browser allows only six connections to one site, so hidden tabs must not hold one each. A part of the page asks to
 * be woken for the topics it shows, checks its own version when woken, and reloads only if the version moved.
 *
 * A part may hold the page while the dispatcher is in the middle of something (a drag, a save, an approval): checks
 * wait, and every part checks once the last hold ends.
 */

type Matches = (topic: LiveTopic) => boolean;
interface Subscriber { matches: Matches; wake: () => void }

interface Live {
  /** Wakes `wake` on a hint whose topic `matches`, when the stream (re)connects, and when the last hold ends. */
  subscribe(matches: Matches, wake: () => void): () => void;
  /** Holds checks until the returned release is called. */
  hold(): () => void;
  held(): boolean;
  /** Whether the stream is live, so checks without a hint can be rare. */
  connected(): boolean;
  /** Reloads the page's server data, once for any number of calls close together. */
  refresh(): void;
}

const LiveContext = createContext<Live | null>(null);

/** How long a refresh waits for others asked for by the same change, so the frame and the page reload once. */
const REFRESH_GATHER_MS = 200;
/** How long to wait before opening a stream again that the server refused, which the browser does not retry. */
const REOPEN_MS = 30_000;

function wake(subscribers: ReadonlySet<Subscriber>, topic: LiveTopic | null) {
  for (const subscriber of [...subscribers]) if (topic === null || subscriber.matches(topic)) subscriber.wake();
}

/** The frame's live updates for the active client; a new client opens a new stream, as the stream is the client's. */
export function LiveChangesProvider({ clientId, children }: { clientId: string; children: ReactNode }) {
  const router = useRouter();
  const routerRef = useRef(router);
  useEffect(() => { routerRef.current = router; }, [router]);
  const subscribers = useRef(new Set<Subscriber>());
  const holds = useRef(0);
  const connected = useRef(false);
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const live = useMemo<Live>(() => ({
    subscribe(matches, wakeUp) {
      const entry = { matches, wake: wakeUp };
      subscribers.current.add(entry);
      return () => { subscribers.current.delete(entry); };
    },
    hold() {
      holds.current += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        holds.current -= 1;
        if (holds.current === 0) wake(subscribers.current, null);
      };
    },
    held: () => holds.current > 0,
    connected: () => connected.current,
    refresh() {
      if (refreshTimer.current !== null) return;
      refreshTimer.current = setTimeout(() => { refreshTimer.current = null; routerRef.current.refresh(); }, REFRESH_GATHER_MS);
    },
  }), []);

  useEffect(() => {
    let source: EventSource | null = null;
    let reopen: ReturnType<typeof setTimeout> | null = null;
    const close = () => {
      source?.close();
      source = null;
      connected.current = false;
      if (reopen !== null) clearTimeout(reopen);
      reopen = null;
    };
    const open = () => {
      if (source !== null || reopen !== null || document.visibilityState !== "visible") return;
      const next = new EventSource("/api/live");
      source = next;
      next.addEventListener("ready", () => { connected.current = true; wake(subscribers.current, null); });
      next.addEventListener("change", event => {
        const topic = liveTopic.safeParse(event.data);
        if (topic.success) wake(subscribers.current, topic.data);
      });
      next.onerror = () => {
        connected.current = false;
        // The browser reconnects a dropped stream by itself, but not one the server refused.
        if (next.readyState === EventSource.CLOSED && source === next) {
          source = null;
          reopen = setTimeout(() => { reopen = null; open(); }, REOPEN_MS);
        }
      };
    };
    const visibility = () => { if (document.visibilityState === "visible") open(); else close(); };
    open();
    document.addEventListener("visibilitychange", visibility);
    return () => { document.removeEventListener("visibilitychange", visibility); close(); };
  }, [clientId]);

  useEffect(() => () => { if (refreshTimer.current !== null) clearTimeout(refreshTimer.current); }, []);

  return <LiveContext.Provider value={live}>{children}</LiveContext.Provider>;
}

function useLive(): Live {
  const live = useContext(LiveContext);
  if (live === null) throw new Error("Live updates are used outside the portal frame");
  return live;
}

/** Reloads the page's server data, gathered with any other reload asked for by the same change. */
export function useLiveRefresh(): () => void {
  return useLive().refresh;
}

/** Holds the page's checks while `busy`; a change found meanwhile is applied once it ends. */
export function useLiveHold(busy: boolean) {
  const live = useLive();
  useEffect(() => busy ? live.hold() : undefined, [live, busy]);
}

/**
 * Calls `onHint` on a hint for one of `topics`, when the stream (re)connects and when a hold ends: for a part that
 * reloads its own data rather than comparing a version.
 */
export function useLiveHint(topics: readonly LiveTopic[], onHint: () => void) {
  const live = useLive();
  const latest = useRef({ topics, onHint });
  useEffect(() => { latest.current = { topics, onHint }; });
  useEffect(() => live.subscribe(topic => latest.current.topics.includes(topic), () => latest.current.onHint()), [live]);
}

/**
 * Tells a part of the page that the data it was rendered with has changed: it asks `url` for the version, and calls
 * `onChange` when the answer differs from `version`. It asks on a hint for one of `topics`, when the stream
 * (re)connects, when the tab is returned to, when a hold ends, and on a timer: every minute while the stream is live,
 * every twenty seconds while it is not, which also catches what no write announces, such as a day passing its 6 a.m.
 * cutoff. A hint that comes while a check is out asks again afterwards, as that check may have read the data before the
 * change. A check that fails is skipped: the page keeps working and the next one tries again.
 */
export function useLiveVersion({ topics, url, version, onChange }: { topics: readonly LiveTopic[]; url: string; version: string; onChange: () => void }) {
  const live = useLive();
  const latest = useRef({ topics, version, onChange });
  useEffect(() => { latest.current = { topics, version, onChange }; });

  useEffect(() => {
    let checking = false, again = false, stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const controller = new AbortController();
    const check = () => {
      if (stopped || document.visibilityState !== "visible" || live.held()) return;
      if (checking) { again = true; return; }
      checking = true;
      fetch(url, { signal: controller.signal, cache: "no-store" })
        .then(async response => {
          if (!response.ok) return;
          const parsed = versionAnswer.safeParse(await response.json());
          if (parsed.success && !stopped && parsed.data.version !== latest.current.version) latest.current.onChange();
        })
        .catch(() => undefined)
        .finally(() => {
          checking = false;
          if (again && !stopped) { again = false; check(); }
        });
    };
    const tick = () => { timer = setTimeout(() => { check(); tick(); }, checkEveryMs(live.connected())); };
    tick();
    const unsubscribe = live.subscribe(topic => latest.current.topics.includes(topic), check);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    return () => {
      stopped = true;
      controller.abort();
      if (timer !== null) clearTimeout(timer);
      unsubscribe();
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
    };
  }, [live, url]);
}

/**
 * Keeps a server-rendered page current (owner's rule, 2026-12-21): `version` is the client's live version the page read
 * before its data (lib/liveVersion.ts). On a hint for one of `topics`, on reconnect, on focus and on the timer it asks
 * /api/live/version, and reloads the page's data when the version moved. It draws nothing.
 */
export function LiveData({ topics, version }: { topics: readonly LiveTopic[]; version: string }) {
  const refresh = useLiveRefresh();
  useLiveVersion({ topics, url: "/api/live/version", version, onChange: refresh });
  return null;
}
