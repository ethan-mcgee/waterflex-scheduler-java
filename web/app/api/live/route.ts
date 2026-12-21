import type { NextRequest } from "next/server";
import { activeClient } from "@/lib/activeClient";
import { liveHub } from "@/lib/liveChanges";
import { COALESCE_MS, coalescer, KEEPALIVE_MS, realTimers, SSE_KEEPALIVE, SSE_RETRY, sseEvent } from "@/lib/liveChangesCore";

// A stream per open page, for the client in its cookie: never rendered at build time or cached.
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * The active client's change hints as server-sent events, for the open pages to check their versions by: `ready` when
 * the server's listener is (again) connected, so the page checks at once, and `change` with a topic (`schedule` or
 * `overnight`) when the client's data of that kind changed. Hints for any other client never reach this stream. The
 * stream carries no data; the page reads its version from its own endpoint.
 */
export async function GET(request: NextRequest) {
  const clientId = (await activeClient(request)).id;
  const hub = liveHub();
  const encoder = new TextEncoder();
  let close: () => void = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const send = (text: string) => {
        if (closed) return;
        try { controller.enqueue(encoder.encode(text)); } catch { close(); }
      };
      const changes = coalescer(COALESCE_MS, topics => { for (const topic of topics) send(sseEvent("change", topic)); }, realTimers);
      const keepalive = setInterval(() => send(SSE_KEEPALIVE), KEEPALIVE_MS);
      send(SSE_RETRY);
      const unsubscribe = hub.subscribe(clientId, event => {
        if (event.kind === "ready") send(sseEvent("ready", "listening"));
        else changes.add(event.topic);
      });
      close = () => {
        if (closed) return;
        closed = true;
        unsubscribe();
        changes.stop();
        clearInterval(keepalive);
        try { controller.close(); } catch { /* the reader already went away */ }
      };
      request.signal.addEventListener("abort", () => close(), { once: true });
    },
    cancel() { close(); },
  });
  return new Response(stream, { headers: {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-store, no-transform",
    Connection: "keep-alive",
    // A proxy in front of the portal must pass each event on at once, not hold it in a buffer.
    "X-Accel-Buffering": "no",
  } });
}
