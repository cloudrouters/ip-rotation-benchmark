import type { Io, IpRead, LinkAnswer } from "../../src/core/types.js";

/** 17 Dec 2026, 14:02:00 UTC: wall clock at virtual time 0. */
export const WALL0 = Date.UTC(2026, 11, 17, 14, 2, 0);

export interface Step<T> {
  ms: number;
  result: T;
  /** Runs when the call starts, before its time passes (for example, to abort). */
  onCall?: () => void;
}

export function times<T>(count: number, step: Step<T>): Step<T>[] {
  return Array.from({ length: count }, () => step);
}

export const ok = (ip: string, ms = 500): Step<IpRead> => ({ ms, result: { ok: true, ip } });
export const fail = (ms = 500, detail = "curl exit 97"): Step<IpRead> => ({
  ms,
  result: { ok: false, detail },
});
export const answer = (status: number, error: string | null = null, ms = 5000): Step<LinkAnswer> => ({
  ms,
  result: { kind: "answer", status, error },
});
export const unreachable = (ms = 1000, detail = "curl exit 7"): Step<LinkAnswer> => ({
  ms,
  result: { kind: "unreachable", detail },
});

export interface FakeIo extends Io {
  readonly log: string[];
  readonly sleeps: number[];
  readonly changeUrls: string[];
  time(): number;
}

/**
 * An io whose clock moves only when a scripted call or a sleep runs, so every
 * duration in a test is exact. Each call takes the next step of its queue.
 */
export function fakeIo(script: { change?: Step<LinkAnswer>[]; read?: Step<IpRead>[] }): FakeIo {
  let t = 0;
  const log: string[] = [];
  const sleeps: number[] = [];
  const changeUrls: string[] = [];
  const change = [...(script.change ?? [])];
  const read = [...(script.read ?? [])];

  const run = <T>(queue: Step<T>[], name: string, signal: AbortSignal): Promise<T> => {
    if (signal.aborted) return Promise.reject(signal.reason as Error);
    const step = queue.shift();
    if (step === undefined) return Promise.reject(new Error(`fake io: no ${name} step left`));
    log.push(name);
    step.onCall?.();
    // onCall may abort the signal; the linter cannot see that through the callback.
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    if (signal.aborted) return Promise.reject(signal.reason as Error);
    t += step.ms;
    return Promise.resolve(step.result);
  };

  return {
    log,
    sleeps,
    changeUrls,
    time: () => t,
    changeIp: (url, signal) => {
      changeUrls.push(url);
      return run(change, "change", signal);
    },
    readIp: (signal) => run(read, "read", signal),
    now: () => t,
    wallNow: () => WALL0 + t,
    sleep: (ms, signal) => {
      if (signal.aborted) return Promise.reject(signal.reason as Error);
      sleeps.push(ms);
      t += ms;
      return Promise.resolve();
    },
  };
}
