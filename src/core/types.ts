export type RotationCount = 10 | 50 | 100 | 500 | "infinite";

export const ROTATION_COUNTS: readonly RotationCount[] = [10, 50, 100, 500, "infinite"];

export type RotationFailure =
  | { kind: "no_new_ip" }
  | { kind: "link_error"; status: number }
  | { kind: "link_unreachable"; detail: string }
  | { kind: "socks5_unreachable"; detail: string };

export interface RotationRecord {
  /** 1-based rotation number. */
  n: number;
  /** Wall-clock time (ms since epoch) when the outcome became known. */
  at: number;
  /** From the first call of the link to the outcome, monotonic. */
  changeMs: number;
  outcome: "new" | "repeat" | "failed";
  ip: string | null;
  /** For a repeat: the rotation the IP was first seen at; 0 is the start IP. */
  firstSeenAt: number | null;
  failure: RotationFailure | null;
}

export type StopReason =
  | { kind: "link_rejected"; status: number }
  | { kind: "link_redirect"; status: number }
  | { kind: "link_unreachable"; since: number }
  | { kind: "link_failing"; status: number; since: number }
  | { kind: "socks5_unreachable"; since: number }
  | { kind: "first_rotation_no_new_ip" };

export type TestEvent =
  | { type: "start"; ip: string; at: number; resumed: boolean }
  | { type: "rotation"; record: RotationRecord }
  | { type: "stopped"; reason: StopReason }
  | { type: "finished" };

export type LinkAnswer =
  /** `remoteIp`: the address curl connected to, for a caller that pinned it (`--resolve`) and checks it. */
  | { kind: "answer"; status: number; error: string | null; remoteIp?: string }
  | { kind: "unreachable"; detail: string };

export type IpRead = { ok: true; ip: string } | { ok: false; detail: string };

export interface Io {
  changeIp(url: string, signal: AbortSignal): Promise<LinkAnswer>;
  readIp(signal: AbortSignal): Promise<IpRead>;
  /** Monotonic milliseconds, for durations. */
  now(): number;
  /** Milliseconds since epoch, for the moments shown to people. */
  wallNow(): number;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
}

export interface History {
  startIp: string;
  records: readonly RotationRecord[];
}

export interface Options {
  linkUrl: string;
  rotations: RotationCount;
  /** Rotations of the same test before a pause or a stop; the test goes on after them. */
  history?: History;
}

export interface RepeatedIp {
  ip: string;
  seenAt: number[];
}

export interface Summary {
  totalRequests: number;
  successful: number;
  failed: number;
  uniqueIps: number;
  repeats: number;
  /** Repeats among successful rotations, 0..1. */
  repeatShare: number;
  maxNewIpsPerHour: number | null;
  firstChangeMs: number | null;
  avgChangeMs: number | null;
  p50Ms: number | null;
  p90Ms: number | null;
  p95Ms: number | null;
  p99Ms: number | null;
  activeMs: number;
  repeatedIps: RepeatedIp[];
}
