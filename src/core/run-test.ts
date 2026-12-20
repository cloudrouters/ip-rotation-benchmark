import {
  FAILURES_TO_STOP,
  LINK_RETRY_WINDOW_MS,
  NEW_IP_WINDOW_MS,
  classifyAnswer,
  nextReadPause,
  stopAfter,
} from "./outcome.js";
import type { LinkFailure } from "./outcome.js";
import { ROTATION_COUNTS } from "./types.js";
import type { Io, Options, RotationFailure, RotationRecord, StopReason, TestEvent } from "./types.js";

const NEVER = new AbortController().signal;

/** A record, a stop without a record, or a record that itself stops the test. */
type RotationResult = { record: RotationRecord; stop?: StopReason } | { stop: StopReason };

/**
 * Runs one test. The next rotation starts only when the consumer asks for the next
 * event, so a consumer that stops asking pauses the test after the rotation in flight.
 * Expected failures are events; the generator throws only on abort or a program error.
 */
export async function* runTest(options: Options, io: Io, signal: AbortSignal = NEVER): AsyncGenerator<TestEvent, void> {
  if (!ROTATION_COUNTS.includes(options.rotations)) {
    throw new RangeError(`rotations must be one of ${ROTATION_COUNTS.join(", ")}`);
  }
  signal.throwIfAborted();

  const history = options.history;
  const resumed = history !== undefined;
  const seen = new Map<string, number>();
  if (history !== undefined) {
    seen.set(history.startIp, 0);
    for (const r of history.records) {
      if (r.ip !== null && !seen.has(r.ip)) seen.set(r.ip, r.n);
    }
  }

  const start = await readStartIp(io, signal);
  if ("stop" in start) {
    yield { type: "stopped", reason: start.stop };
    return;
  }
  if (!resumed) seen.set(start.ip, 0);
  yield { type: "start", ip: start.ip, at: io.wallNow(), resumed };

  let previousIp = start.ip;
  const runRecords: RotationRecord[] = [];
  for (let n = (history?.records.length ?? 0) + 1; options.rotations === "infinite" || n <= options.rotations; n++) {
    const result = await rotate(n, options.linkUrl, previousIp, seen, io, signal);
    if (!("record" in result)) {
      yield { type: "stopped", reason: result.stop };
      return;
    }
    const { record } = result;
    runRecords.push(record);
    if (record.ip !== null) {
      previousIp = record.ip;
      if (!seen.has(record.ip)) seen.set(record.ip, n);
    }
    yield { type: "rotation", record };
    const stop = result.stop ?? stopAfter(runRecords, resumed);
    if (stop !== null) {
      yield { type: "stopped", reason: stop };
      return;
    }
  }
  yield { type: "finished" };
}

async function readStartIp(io: Io, signal: AbortSignal): Promise<{ ip: string } | { stop: StopReason }> {
  let firstFailureAt: number | null = null;
  let pause: number | null = null;
  for (let attempt = 1; ; attempt++) {
    const read = await io.readIp(signal);
    if (read.ok) return { ip: read.ip };
    firstFailureAt ??= io.wallNow();
    if (attempt >= FAILURES_TO_STOP) return { stop: { kind: "socks5_unreachable", since: firstFailureAt } };
    pause = nextReadPause(pause);
    await io.sleep(pause, signal);
  }
}

async function rotate(
  n: number,
  linkUrl: string,
  previousIp: string,
  seen: ReadonlyMap<string, number>,
  io: Io,
  signal: AbortSignal,
): Promise<RotationResult> {
  const t0 = io.now();
  const done = (ip: string | null, failure: RotationFailure | null): RotationResult => {
    const firstSeenAt = ip === null ? undefined : seen.get(ip);
    const outcome = failure !== null ? "failed" : firstSeenAt === undefined ? "new" : "repeat";
    return {
      record: {
        n,
        at: io.wallNow(),
        changeMs: io.now() - t0,
        outcome,
        ip: failure === null ? ip : null,
        firstSeenAt: outcome === "repeat" ? (firstSeenAt ?? null) : null,
        failure,
      },
    };
  };

  let failingSince: { mono: number; wall: number } | null = null;
  let pause: number | null = null;
  for (;;) {
    const answer = await io.changeIp(linkUrl, signal);
    const action = classifyAnswer(answer, io.now() - t0);
    switch (action.kind) {
      case "call_again":
        // The link answered that the change goes on: it works, so its failures start again.
        failingSince = null;
        pause = null;
        continue;
      case "stop":
        return { stop: action.reason };
      case "retry": {
        failingSince ??= { mono: io.now(), wall: io.wallNow() };
        if (io.now() - failingSince.mono >= LINK_RETRY_WINDOW_MS) {
          return { ...done(null, action.failure), stop: linkStop(action.failure, failingSince.wall) };
        }
        pause = nextReadPause(pause);
        await io.sleep(pause, signal);
        continue;
      }
      case "fail":
        return done(null, { kind: "link_error", status: action.status });
      case "read_once": {
        const read = await io.readIp(signal);
        if (!read.ok) return done(null, { kind: "socks5_unreachable", detail: read.detail });
        // The same IP is a repeat only when it is a known one; after a continue the
        // reference IP may be one the test never counted.
        if (read.ip === previousIp && !seen.has(read.ip)) return done(null, { kind: "no_new_ip" });
        return done(read.ip, null);
      }
      case "await_new_ip":
        return awaitNewIp(previousIp, io, signal, done);
    }
  }
}

function linkStop(failure: LinkFailure, since: number): StopReason {
  return failure.kind === "link_unreachable"
    ? { kind: "link_unreachable", since }
    : { kind: "link_failing", status: failure.status, since };
}

async function awaitNewIp(
  previousIp: string,
  io: Io,
  signal: AbortSignal,
  done: (ip: string | null, failure: RotationFailure | null) => RotationResult,
): Promise<RotationResult> {
  const deadline = io.now() + NEW_IP_WINDOW_MS;
  let lastFailure: string | null = null;
  let anyGoodRead = false;
  let pause: number | null = null;
  while (io.now() < deadline) {
    const read = await io.readIp(signal);
    if (read.ok) {
      if (read.ip !== previousIp) return done(read.ip, null);
      anyGoodRead = true;
      pause = null;
      continue;
    }
    lastFailure = read.detail;
    pause = nextReadPause(pause);
    const wait = Math.min(pause, deadline - io.now());
    if (wait > 0) await io.sleep(wait, signal);
  }
  if (anyGoodRead || lastFailure === null) return done(null, { kind: "no_new_ip" });
  return done(null, { kind: "socks5_unreachable", detail: lastFailure });
}
