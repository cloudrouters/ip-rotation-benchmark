import { describe, expect, it } from "vitest";
import { runTest } from "../../src/core/run-test.js";
import type { Options, RotationRecord, TestEvent } from "../../src/core/types.js";
import { WALL0, answer, fail, fakeIo, ok, times, unreachable } from "../helpers/fake-io.js";

const LINK = "https://example.com/change";
const MIN5 = 5 * 60 * 1000;

const opts = (extra: Partial<Options> = {}): Options => ({ linkUrl: LINK, rotations: 10, ...extra });

async function collect(gen: AsyncGenerator<TestEvent>, max = 1000): Promise<TestEvent[]> {
  const events: TestEvent[] = [];
  for await (const event of gen) {
    events.push(event);
    if (events.length >= max) break;
  }
  return events;
}

const rotations = (events: TestEvent[]): RotationRecord[] =>
  events.flatMap((e) => (e.type === "rotation" ? [e.record] : []));

const last = (events: TestEvent[]): TestEvent | undefined => events[events.length - 1];

/** Script steps for one rotation that answers 2xx and shows `ip` on the second read. */
const goodRotation = (ip: string, prev: string) => ({
  change: [answer(200)],
  read: [ok(prev), ok(ip)],
});

function script(startIp: string, ips: string[]) {
  const change = [];
  const read = [ok(startIp)];
  let prev = startIp;
  for (const ip of ips) {
    const r = goodRotation(ip, prev);
    change.push(...r.change);
    read.push(...r.read);
    prev = ip;
  }
  return { change, read };
}

describe("runTest: start", () => {
  it("reads the start IP first and reports it", async () => {
    const io = fakeIo({ read: [ok("203.0.113.1")], change: [] });
    const gen = runTest(opts(), io);
    const first = await gen.next();
    expect(first.value).toEqual({ type: "start", ip: "203.0.113.1", at: WALL0 + 500, resumed: false });
    expect(io.log).toEqual(["read"]);
  });

  it("stops after three failed start reads, with growing pauses between them", async () => {
    const io = fakeIo({ read: [fail(), fail(), fail()] });
    const events = await collect(runTest(opts(), io));
    expect(events).toEqual([
      { type: "stopped", reason: { kind: "socks5_unreachable", since: WALL0 + 500 } },
    ]);
    expect(io.sleeps).toEqual([250, 500]);
    expect(io.log).toEqual(["read", "read", "read"]);
  });

  it("goes on when a start read fails once", async () => {
    const io = fakeIo({ read: [fail(), ok("203.0.113.1")] });
    const first = await runTest(opts(), io).next();
    expect(first.value).toMatchObject({ type: "start", ip: "203.0.113.1" });
  });
});

describe("runTest: rotation outcomes", () => {
  it("records a new IP; reads IP only after the link answered; no pause between good reads", async () => {
    const io = fakeIo(script("203.0.113.1", ["203.0.113.2"]));
    const gen = runTest(opts(), io);
    await gen.next();
    const r = await gen.next();
    expect(r.value).toEqual({
      type: "rotation",
      record: {
        n: 1,
        at: WALL0 + 500 + 6000,
        changeMs: 6000,
        outcome: "new",
        ip: "203.0.113.2",
        firstSeenAt: null,
        failure: null,
      },
    });
    expect(io.log).toEqual(["read", "change", "read", "read"]);
    expect(io.changeUrls).toEqual([LINK]);
    expect(io.sleeps).toEqual([]);
  });

  it("marks an IP seen before as a repeat with the rotation it was first seen at (0 = before the test)", async () => {
    const io = fakeIo(script("203.0.113.1", ["203.0.113.2", "203.0.113.1", "203.0.113.2"]));
    const events = await collect(runTest(opts(), io), 4);
    expect(rotations(events).map((r) => [r.outcome, r.ip, r.firstSeenAt])).toEqual([
      ["new", "203.0.113.2", null],
      ["repeat", "203.0.113.1", 0],
      ["repeat", "203.0.113.2", 1],
    ]);
  });

  it("first rotation without a new IP in 5 minutes after the answer: failed, then stopped as 1b", async () => {
    const io = fakeIo({ read: [ok("203.0.113.1"), ...times(400, ok("203.0.113.1", 1000))], change: [answer(200)] });
    const events = await collect(runTest(opts(), io));
    const [rec] = rotations(events);
    expect(rec).toMatchObject({ n: 1, outcome: "failed", ip: null, firstSeenAt: null, failure: { kind: "no_new_ip" } });
    // The window is 5 minutes from the answer (at 5.5 s), not from the call.
    expect(rec?.changeMs).toBeGreaterThanOrEqual(5000 + MIN5);
    expect(rec?.changeMs).toBeLessThanOrEqual(5000 + MIN5 + 1000);
    expect(last(events)).toEqual({ type: "stopped", reason: { kind: "first_rotation_no_new_ip" } });
  });

  it("a later rotation without a new IP is a failed rotation, and the test goes on", async () => {
    const s = script("203.0.113.1", ["203.0.113.2"]);
    s.change.push(answer(200));
    s.read.push(...times(301, ok("203.0.113.2", 1000)));
    const more = goodRotation("203.0.113.3", "203.0.113.2");
    s.change.push(...more.change);
    s.read.push(...more.read);
    const io = fakeIo(s);
    const events = await collect(runTest(opts(), io), 4);
    expect(rotations(events).map((r) => r.failure?.kind ?? r.outcome)).toEqual(["new", "no_new_ip", "new"]);
  });

  it.each([401, 403, 404, 410])("stops on HTTP %i without recording a rotation", async (status) => {
    const io = fakeIo({ read: [ok("203.0.113.1")], change: [answer(status)] });
    const events = await collect(runTest(opts(), io));
    expect(rotations(events)).toEqual([]);
    expect(last(events)).toEqual({ type: "stopped", reason: { kind: "link_rejected", status } });
    expect(io.log).toEqual(["read", "change"]);
  });

  it.each([301, 302, 307, 308])("stops on a redirect (HTTP %i) without following it", async (status) => {
    const io = fakeIo({ read: [ok("203.0.113.1")], change: [answer(status)] });
    const events = await collect(runTest(opts(), io));
    expect(rotations(events)).toEqual([]);
    expect(last(events)).toEqual({ type: "stopped", reason: { kind: "link_redirect", status } });
  });

  it("504 change_timeout calls the link again in the same rotation; time counts from the first call", async () => {
    const io = fakeIo({
      read: [ok("203.0.113.1"), ok("203.0.113.2")],
      change: [answer(504, "change_timeout", 60_000), answer(200, null, 4000)],
    });
    const gen = runTest(opts(), io);
    await gen.next();
    const r = await gen.next();
    expect(r.value).toMatchObject({ type: "rotation", record: { n: 1, outcome: "new", changeMs: 64_500 } });
    expect(io.log).toEqual(["read", "change", "change", "read"]);
  });

  it("change_timeout calls stop after 16 minutes from the first call: failed rotation with the code", async () => {
    const io = fakeIo({
      read: [ok("203.0.113.1")],
      change: times(20, answer(504, "change_timeout", 5 * 60_000)),
    });
    const gen = runTest(opts(), io);
    await gen.next();
    const r = await gen.next();
    expect(r.value).toMatchObject({ type: "rotation", record: { outcome: "failed", failure: { kind: "link_error", status: 504 } } });
    expect(io.log.filter((x) => x === "change").length).toBe(4);
  });

  it.each(["same_ip", "ip_not_changed"])("error %s: one read at once; the same IP is a repeat", async (error) => {
    const io = fakeIo({ read: [ok("203.0.113.1"), ok("203.0.113.1")], change: [answer(504, error)] });
    const gen = runTest(opts(), io);
    await gen.next();
    const r = await gen.next();
    expect(r.value).toMatchObject({
      type: "rotation",
      record: { outcome: "repeat", ip: "203.0.113.1", firstSeenAt: 0, failure: null, changeMs: 5500 },
    });
    expect(io.log).toEqual(["read", "change", "read"]);
  });

  it("error same_ip but the read shows a new IP: success", async () => {
    const io = fakeIo({ read: [ok("203.0.113.1"), ok("203.0.113.3")], change: [answer(504, "same_ip")] });
    const gen = runTest(opts(), io);
    await gen.next();
    const r = await gen.next();
    expect(r.value).toMatchObject({ record: { outcome: "new", ip: "203.0.113.3" } });
  });

  it("error same_ip and the read fails: failed rotation (SOCKS5)", async () => {
    const io = fakeIo({ read: [ok("203.0.113.1"), fail()], change: [answer(504, "same_ip")] });
    const gen = runTest(opts(), io);
    await gen.next();
    const r = await gen.next();
    expect(r.value).toMatchObject({ record: { outcome: "failed", failure: { kind: "socks5_unreachable" } } });
  });

  it.each([
    [409, "change_in_progress"],
    [429, "rate_limited"],
    [429, null],
    [502, "router_unavailable"],
    [502, "no_free_router"],
    [503, "service_busy"],
    [504, "change_not_started"],
    [503, null],
    [500, "some_other_error"],
  ])("a transient failure (HTTP %i %s): the link is called again after a pause in the same rotation", async (status, error) => {
    const io = fakeIo({
      read: [ok("203.0.113.1"), ok("203.0.113.1"), ok("203.0.113.2")],
      change: [answer(status, error), answer(200)],
    });
    const events = await collect(runTest(opts(), io), 2);
    expect(rotations(events)[0]).toMatchObject({ n: 1, outcome: "new", ip: "203.0.113.2", changeMs: 5000 + 250 + 5000 + 1000 });
    expect(io.sleeps).toEqual([250]);
    expect(io.log).toEqual(["read", "change", "change", "read", "read"]);
  });

  it.each([
    [500, "change_failed"],
    [409, "no_unique_ip"],
    [502, "ip_unverified"],
    [503, "history_unavailable"],
    [503, "change_interrupted"],
    [400, null],
    [405, null],
    [418, null],
  ])("any other answer (HTTP %i %s): failed rotation with the code, no IP read", async (status, error) => {
    const s = script("203.0.113.1", []);
    s.change.push(answer(status, error));
    const more = goodRotation("203.0.113.2", "203.0.113.1");
    s.change.push(...more.change);
    s.read.push(...more.read);
    const io = fakeIo(s);
    const events = await collect(runTest(opts(), io), 3);
    const [first, second] = rotations(events);
    expect(first).toMatchObject({ n: 1, outcome: "failed", ip: null, failure: { kind: "link_error", status } });
    expect(second).toMatchObject({ n: 2, outcome: "new" });
    expect(io.log.slice(0, 3)).toEqual(["read", "change", "change"]);
  });

  it("three failing answers in a row stop the test with the last code and when it started", async () => {
    const io = fakeIo({
      read: [ok("203.0.113.1")],
      change: [answer(500, "change_failed"), answer(409, "no_unique_ip"), answer(500, "change_failed")],
    });
    const events = await collect(runTest(opts(), io));
    expect(rotations(events)).toHaveLength(3);
    expect(last(events)).toEqual({
      type: "stopped",
      reason: { kind: "link_failing", status: 500, since: WALL0 + 500 + 5000 },
    });
  });

  it("a success between failures resets the count", async () => {
    const s = script("203.0.113.1", []);
    s.change.push(answer(500, "change_failed"), answer(500, "change_failed"));
    const g = goodRotation("203.0.113.2", "203.0.113.1");
    s.change.push(...g.change);
    s.read.push(...g.read);
    s.change.push(answer(500, "change_failed"));
    const g2 = goodRotation("203.0.113.3", "203.0.113.2");
    s.change.push(...g2.change);
    s.read.push(...g2.read);
    const events = await collect(runTest(opts(), fakeIo(s)), 6);
    expect(events.some((e) => e.type === "stopped")).toBe(false);
    expect(rotations(events)).toHaveLength(5);
  });

  it("SOCKS5 fails after a 2xx answer: reads retry with pauses 0.25 s up to 2 s, then the new IP", async () => {
    const io = fakeIo({
      read: [ok("203.0.113.1"), fail(), fail(), fail(), fail(), fail(), ok("203.0.113.2")],
      change: [answer(200)],
    });
    const gen = runTest(opts(), io);
    await gen.next();
    const r = await gen.next();
    expect(r.value).toMatchObject({ record: { outcome: "new", ip: "203.0.113.2" } });
    expect(io.sleeps).toEqual([250, 500, 1000, 2000, 2000]);
  });

  it("a good read with the old IP resets the pause", async () => {
    const io = fakeIo({
      read: [ok("203.0.113.1"), fail(), fail(), ok("203.0.113.1"), fail(), ok("203.0.113.2")],
      change: [answer(200)],
    });
    const gen = runTest(opts(), io);
    await gen.next();
    await gen.next();
    expect(io.sleeps).toEqual([250, 500, 250]);
  });

  it("no good read in the whole window: failed rotation (SOCKS5); three in a row stop", async () => {
    const io = fakeIo({
      read: [ok("203.0.113.1"), ...times(3000, fail(10_000))],
      change: [answer(200), answer(200), answer(200)],
    });
    const events = await collect(runTest(opts(), io));
    const recs = rotations(events);
    expect(recs.map((r) => r.failure?.kind)).toEqual(["socks5_unreachable", "socks5_unreachable", "socks5_unreachable"]);
    expect(last(events)).toEqual({
      type: "stopped",
      reason: { kind: "socks5_unreachable", since: recs[0]?.at },
    });
  });

  it("some reads good but always the old IP: no new IP, not a SOCKS5 failure", async () => {
    const io = fakeIo({
      read: [ok("203.0.113.1"), fail(), ...times(400, ok("203.0.113.1", 1000))],
      change: [answer(200)],
    });
    const events = await collect(runTest(opts(), io));
    expect(rotations(events)[0]?.failure).toEqual({ kind: "no_new_ip" });
  });
});

describe("runTest: options and flow", () => {
  it.each([1, 7, 20, 1000, 0, -10])("rejects %i rotations", async (n) => {
    const io = fakeIo({ read: [ok("203.0.113.1")] });
    await expect(runTest(opts({ rotations: n as Options["rotations"] }), io).next()).rejects.toThrow(RangeError);
    expect(io.log).toEqual([]);
  });

  it("runs exactly the asked number of rotations, then finishes", async () => {
    const ips = Array.from({ length: 10 }, (_, i) => `203.0.113.${String(i + 2)}`);
    const io = fakeIo(script("203.0.113.1", ips));
    const events = await collect(runTest(opts(), io));
    expect(rotations(events).map((r) => r.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(last(events)).toEqual({ type: "finished" });
    expect(io.log.filter((x) => x === "change")).toHaveLength(10);
  });

  it("No limit never finishes by itself", async () => {
    const ips = Array.from({ length: 30 }, (_, i) => `203.0.113.${String(i + 2)}`);
    const io = fakeIo(script("203.0.113.1", ips));
    const events = await collect(runTest(opts({ rotations: "infinite" }), io), 31);
    expect(rotations(events)).toHaveLength(30);
    expect(events.some((e) => e.type === "finished")).toBe(false);
  });

  it("pause: no next call of the link until the consumer asks for the next event", async () => {
    const io = fakeIo(script("203.0.113.1", ["203.0.113.2", "203.0.113.3"]));
    const gen = runTest(opts(), io);
    await gen.next();
    await gen.next();
    const callsAtPause = io.log.length;
    await Promise.resolve();
    expect(io.log.length).toBe(callsAtPause);
    expect(io.log.filter((x) => x === "change")).toHaveLength(1);
    const r = await gen.next();
    expect(r.value).toMatchObject({ record: { n: 2, ip: "203.0.113.3" } });
  });

  it("abort in the middle of a change: the generator rejects with the reason, nothing is recorded", async () => {
    const ctrl = new AbortController();
    const reason = new Error("lease lost");
    const io = fakeIo({
      read: [ok("203.0.113.1")],
      change: [{ ...answer(200), onCall: () => { ctrl.abort(reason); } }],
    });
    const gen = runTest(opts(), io, ctrl.signal);
    await gen.next();
    await expect(gen.next()).rejects.toBe(reason);
  });

  it("an already aborted signal does nothing", async () => {
    const ctrl = new AbortController();
    ctrl.abort(new Error("gone"));
    const io = fakeIo({ read: [ok("203.0.113.1")] });
    await expect(runTest(opts(), io, ctrl.signal).next()).rejects.toThrow("gone");
    expect(io.log).toEqual([]);
  });

  it("continue: reads the current IP as the new reference, numbers go on, repeats know the history", async () => {
    const history = {
      startIp: "203.0.113.1",
      records: [
        { n: 1, at: WALL0, changeMs: 6000, outcome: "new", ip: "203.0.113.2", firstSeenAt: null, failure: null },
        { n: 2, at: WALL0, changeMs: 300_000, outcome: "failed", ip: null, firstSeenAt: null, failure: { kind: "no_new_ip" } },
      ] satisfies RotationRecord[],
    };
    const io = fakeIo({
      read: [ok("203.0.113.9"), ok("203.0.113.9"), ok("203.0.113.2")],
      change: [answer(200)],
    });
    const gen = runTest(opts({ history }), io);
    const start = await gen.next();
    expect(start.value).toEqual({ type: "start", ip: "203.0.113.9", at: WALL0 + 500, resumed: true });
    const r = await gen.next();
    expect(r.value).toMatchObject({ record: { n: 3, outcome: "repeat", ip: "203.0.113.2", firstSeenAt: 1 } });
  });

  it("continue: the IP that drifted during the pause is not counted, and the same IP after a call is no new IP", async () => {
    const history = { startIp: "203.0.113.1", records: [] as RotationRecord[] };
    const io = fakeIo({ read: [ok("203.0.113.9"), ...times(400, ok("203.0.113.9", 1000))], change: [answer(200)] });
    const events = await collect(runTest(opts({ history }), io), 2);
    expect(rotations(events)[0]).toMatchObject({ n: 1, failure: { kind: "no_new_ip" } });
  });

  it("continue: failures before the pause do not count toward a stop", async () => {
    const failed = (n: number): RotationRecord => ({
      n, at: WALL0, changeMs: 5000, outcome: "failed", ip: null, firstSeenAt: null, failure: { kind: "link_error", status: 503 },
    });
    const history = { startIp: "203.0.113.1", records: [failed(1), failed(2)] };
    const g = goodRotation("203.0.113.2", "203.0.113.1");
    const io = fakeIo({ read: [ok("203.0.113.1"), ...g.read], change: [answer(500, "change_failed"), ...g.change] });
    const events = await collect(runTest(opts({ history }), io), 3);
    expect(events.some((e) => e.type === "stopped")).toBe(false);
    expect(rotations(events).map((r) => r.n)).toEqual([3, 4]);
  });

  it("continue after the last rotation was done finishes at once", async () => {
    const rec = (n: number): RotationRecord => ({
      n, at: WALL0, changeMs: 1000, outcome: "new", ip: `203.0.113.${String(n + 1)}`, firstSeenAt: null, failure: null,
    });
    const history = { startIp: "203.0.113.1", records: Array.from({ length: 10 }, (_, i) => rec(i + 1)) };
    const io = fakeIo({ read: [ok("203.0.113.11")] });
    const events = await collect(runTest(opts({ history }), io));
    expect(events.map((e) => e.type)).toEqual(["start", "finished"]);
    expect(io.log).toEqual(["read"]);
  });
});

describe("runTest: a failing link is polled for up to 5 minutes", () => {
  const ROUTER_DOWN = (ms = 500) => answer(502, "router_unavailable", ms);

  it("502 for 3 seconds, then 2xx: one successful rotation, the wait counts in its time (test 83a947ce)", async () => {
    const io = fakeIo({
      read: [ok("203.0.113.1"), ok("203.0.113.1"), ok("203.0.113.2")],
      change: [ROUTER_DOWN(), ROUTER_DOWN(), ROUTER_DOWN(), answer(200, null, 500)],
    });
    const events = await collect(runTest(opts(), io), 2);
    expect(io.sleeps).toEqual([250, 500, 1000]);
    expect(rotations(events)).toEqual([
      { n: 1, at: WALL0 + 500 + 4750, changeMs: 3750 + 1000, outcome: "new", ip: "203.0.113.2", firstSeenAt: null, failure: null },
    ]);
  });

  it("failing for 5 minutes: one failed rotation with the last code, then a stop since the first failure", async () => {
    const io = fakeIo({ read: [ok("203.0.113.1")], change: times(200, answer(503)) });
    const events = await collect(runTest(opts(), io));
    expect(rotations(events)).toHaveLength(1);
    expect(rotations(events)[0]).toMatchObject({ n: 1, outcome: "failed", ip: null, failure: { kind: "link_error", status: 503 } });
    expect(last(events)).toEqual({ type: "stopped", reason: { kind: "link_failing", status: 503, since: WALL0 + 500 + 5000 } });
    const failingFor = io.time() - (500 + 5000);
    expect(failingFor).toBeGreaterThanOrEqual(MIN5);
    expect(failingFor).toBeLessThan(MIN5 + 2000 + 5000);
  });

  it("the pause between calls grows like the read pauses and stays at 2 s", async () => {
    const io = fakeIo({ read: [ok("203.0.113.1")], change: times(200, answer(503)) });
    await collect(runTest(opts(), io));
    expect(io.sleeps.slice(0, 6)).toEqual([250, 500, 1000, 2000, 2000, 2000]);
    expect(Math.max(...io.sleeps)).toBe(2000);
  });

  it("no network to the link for 5 minutes: failed rotation, stop since the first failure", async () => {
    const io = fakeIo({ read: [ok("203.0.113.1")], change: times(400, unreachable()) });
    const events = await collect(runTest(opts(), io));
    expect(rotations(events).map((r) => r.failure)).toEqual([{ kind: "link_unreachable", detail: "curl exit 7" }]);
    expect(last(events)).toEqual({ type: "stopped", reason: { kind: "link_unreachable", since: WALL0 + 1500 } });
    expect(io.time() - 1500).toBeGreaterThanOrEqual(MIN5);
  });

  it("a short loss of network to the link: the rotation goes on", async () => {
    const io = fakeIo({
      read: [ok("203.0.113.1"), ok("203.0.113.2")],
      change: [unreachable(), unreachable(), answer(200, null, 500)],
    });
    const events = await collect(runTest(opts(), io), 2);
    expect(rotations(events)[0]).toMatchObject({ n: 1, outcome: "new", ip: "203.0.113.2" });
    expect(io.sleeps).toEqual([250, 500]);
  });

  it("a rejection while polling stops at once without a record", async () => {
    const io = fakeIo({ read: [ok("203.0.113.1")], change: [ROUTER_DOWN(), answer(401)] });
    const events = await collect(runTest(opts(), io));
    expect(rotations(events)).toEqual([]);
    expect(last(events)).toEqual({ type: "stopped", reason: { kind: "link_rejected", status: 401 } });
  });

  it("change_timeout while polling starts the 5 minutes again", async () => {
    const io = fakeIo({
      read: [ok("203.0.113.1"), ok("203.0.113.2")],
      change: [ROUTER_DOWN(), answer(504, "change_timeout", 6 * 60_000), ROUTER_DOWN(), answer(200, null, 500)],
    });
    const events = await collect(runTest(opts(), io), 2);
    expect(rotations(events)[0]).toMatchObject({ n: 1, outcome: "new", ip: "203.0.113.2" });
    expect(io.sleeps).toEqual([250, 250]);
  });

  it("abort during a pause between calls: the generator rejects, nothing is recorded, no next call", async () => {
    const ctrl = new AbortController();
    const reason = new Error("lease lost");
    const io = fakeIo({ read: [ok("203.0.113.1")], change: [ROUTER_DOWN(), answer(200)] });
    const aborting = {
      ...io,
      sleep: (ms: number, signal: AbortSignal) => {
        ctrl.abort(reason);
        return io.sleep(ms, signal);
      },
    };
    const gen = runTest(opts(), aborting, ctrl.signal);
    await gen.next();
    await expect(gen.next()).rejects.toBe(reason);
    expect(io.log).toEqual(["read", "change"]);
  });
});
