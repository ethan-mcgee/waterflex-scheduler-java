import { test } from "node:test";
import assert from "node:assert/strict";
import { checkEveryMs, coalescer, LIVE_CHANNEL, LiveHub, listenedSchema, parseLiveChange, reconnectDelayMs, sseEvent, type ListenConnection,
  type LiveEvent, type LiveTopic, type Timers } from "./liveChangesCore";

/** Timers run by hand: `run` fires every timer due by `ms` since the start, in order. */
function manualTimers() {
  let now = 0, next = 0;
  const pending = new Map<number, { at: number; callback: () => void }>();
  const timers: Timers<number> = {
    set(callback, ms) { const id = next++; pending.set(id, { at: now + ms, callback }); return id; },
    clear(id) { pending.delete(id); },
  };
  const run = (ms: number) => {
    now += ms;
    for (;;) {
      const due = [...pending].filter(([, timer]) => timer.at <= now).sort((a, b) => a[1].at - b[1].at)[0];
      if (due === undefined) return;
      pending.delete(due[0]);
      due[1].callback();
    }
  };
  return { timers, run, count: () => pending.size };
}

/** A listening connection the test drives: it records LISTEN, and the test sends notifications or drops it. */
class FakeConnection implements ListenConnection {
  readonly queries: string[] = [];
  ended = false;
  private readonly notifications: Array<(message: { channel: string; payload?: string }) => void> = [];
  private readonly errors: Array<(error: Error) => void> = [];
  constructor(private readonly refuse = false) {}
  connect() { return this.refuse ? Promise.reject(new Error("connection refused")) : Promise.resolve(); }
  query(sql: string) { this.queries.push(sql); return Promise.resolve(); }
  onNotification(listener: (message: { channel: string; payload?: string }) => void) { this.notifications.push(listener); }
  onError(listener: (error: Error) => void) { this.errors.push(listener); }
  onEnd() { /* the test drops the connection with fail() */ }
  end() { this.ended = true; return Promise.resolve(); }
  notify(payload: string, channel = LIVE_CHANNEL) { for (const listener of this.notifications) listener({ channel, payload }); }
  fail() { for (const listener of this.errors) listener(new Error("connection lost")); }
}

const settle = () => new Promise(resolve => setImmediate(resolve));

test("a payload is read as schema, client and a known topic, and anything else is not a change", () => {
  assert.deepEqual(parseLiveChange("public|hurst-water|schedule"), { schema: "public", clientId: "hurst-water", topic: "schedule" });
  assert.deepEqual(parseLiveChange("nullability_ui|default|overnight"), { schema: "nullability_ui", clientId: "default", topic: "overnight" });
  // Every topic a trigger names is read; the payload is the trigger's, so a topic the portal does not know is refused.
  for (const topic of ["roster", "time_off", "branches", "settings", "reason_codes", "accounts"])
    assert.deepEqual(parseLiveChange(`public|default|${topic}`), { schema: "public", clientId: "default", topic });
  assert.equal(parseLiveChange("public|default|timeoff"), null);
  for (const payload of ["", "public|default", "public|default|weather", "|default|schedule", "public||schedule", "public|default|schedule|extra"])
    assert.equal(parseLiveChange(payload), null, payload);
  assert.equal(listenedSchema(null), "public");
  assert.equal(listenedSchema("nullability_ui"), "nullability_ui");
});

test("a page checks rarely while the stream is live and as often as before while it is not", () => {
  assert.equal(checkEveryMs(true), 60_000);
  assert.equal(checkEveryMs(false), 20_000);
});

test("an event is framed for the stream and cannot carry a line break", () => {
  assert.equal(sseEvent("change", "schedule"), "event: change\ndata: schedule\n\n");
  assert.throws(() => sseEvent("change", "schedule\nevent: ready"), /line break/);
});

test("the listener waits longer after each failed reconnect, up to thirty seconds", () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 20].map(reconnectDelayMs), [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000]);
  assert.throws(() => reconnectDelayMs(-1), /Not a reconnect attempt/);
});

test("a burst of hints sends each topic once, in the order first seen, and a stopped stream sends nothing", () => {
  const { timers, run } = manualTimers();
  const sent: LiveTopic[][] = [];
  const gather = coalescer(250, topics => sent.push(topics), timers);
  gather.add("schedule"); gather.add("overnight"); gather.add("schedule");
  run(249);
  assert.deepEqual(sent, []);
  run(1);
  assert.deepEqual(sent, [["schedule", "overnight"]]);
  gather.add("overnight");
  gather.stop();
  run(1_000);
  assert.deepEqual(sent, [["schedule", "overnight"]]);
});

test("the hub listens once for every subscriber, says ready, and passes a client's hints only to that client in its own schema", async () => {
  const { timers } = manualTimers();
  const opened: FakeConnection[] = [];
  const logged: string[] = [];
  const hub = new LiveHub(() => { const connection = new FakeConnection(); opened.push(connection); return connection; }, "public", timers, message => logged.push(message));
  const hurst: LiveEvent[] = [], other: LiveEvent[] = [];
  hub.subscribe("hurst-water", event => hurst.push(event));
  hub.subscribe("default", event => other.push(event));
  await settle();
  assert.equal(opened.length, 1);
  assert.deepEqual(opened[0]?.queries, [`LISTEN ${LIVE_CHANNEL}`]);
  assert.ok(hub.isConnected());
  assert.deepEqual(hurst, [{ kind: "ready" }]);

  opened[0]?.notify("public|hurst-water|overnight");
  opened[0]?.notify("nullability_ui|hurst-water|schedule");
  opened[0]?.notify("public|hurst-water|schedule", "another_channel");
  opened[0]?.notify("public|hurst-water|weather");
  // Another schema's topic this build does not know is not this portal's to report.
  opened[0]?.notify("nullability_ui|hurst-water|weather");
  assert.deepEqual(hurst, [{ kind: "ready" }, { kind: "change", topic: "overnight" }]);
  assert.deepEqual(other, [{ kind: "ready" }]);
  assert.deepEqual(logged, ["Live change payload not understood"]);

  // A later subscriber hears ready at once, without another connection.
  const late: LiveEvent[] = [];
  const unsubscribe = hub.subscribe("hurst-water", event => late.push(event));
  assert.deepEqual(late, [{ kind: "ready" }]);
  unsubscribe();
  opened[0]?.notify("public|hurst-water|schedule");
  assert.deepEqual(late, [{ kind: "ready" }]);
  assert.equal(opened.length, 1);
});

test("a dropped listener reconnects with backoff and tells every subscriber to check again, as hints sent meanwhile are lost", async () => {
  const { timers, run } = manualTimers();
  const opened: FakeConnection[] = [];
  const refusals = [false, true, false];
  const hub = new LiveHub(() => { const connection = new FakeConnection(refusals[opened.length] ?? false); opened.push(connection); return connection; },
    "public", timers, () => undefined);
  const events: LiveEvent[] = [];
  hub.subscribe("hurst-water", event => events.push(event));
  await settle();
  assert.deepEqual(events, [{ kind: "ready" }]);

  opened[0]?.fail();
  assert.equal(hub.isConnected(), false);
  assert.ok(opened[0]?.ended);
  run(999);
  assert.equal(opened.length, 1);
  run(1);
  await settle();
  // The second attempt is refused, so the third waits twice as long.
  assert.equal(opened.length, 2);
  assert.equal(hub.isConnected(), false);
  run(1_999);
  assert.equal(opened.length, 2);
  run(1);
  await settle();
  assert.equal(opened.length, 3);
  assert.ok(hub.isConnected());
  assert.deepEqual(events, [{ kind: "ready" }, { kind: "ready" }]);
  opened[2]?.notify("public|hurst-water|schedule");
  assert.deepEqual(events.at(-1), { kind: "change", topic: "schedule" });
});
