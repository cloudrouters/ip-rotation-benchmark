import type { LinkAnswer, RotationRecord, StopReason } from "./types.js";

/** How long a link may keep answering "still changing" (15 min search + 30 s queue + 30 s margin). */
export const LINK_ANSWER_LIMIT_MS = 16 * 60 * 1000;
/** How long the new IP is awaited after a 2xx answer. */
export const NEW_IP_WINDOW_MS = 5 * 60 * 1000;
/** Failures of one kind in a row that stop the test. */
export const FAILURES_TO_STOP = 3;
export const READ_RETRY_FIRST_MS = 250;
export const READ_RETRY_MAX_MS = 2000;

const REJECTED = new Set([401, 403, 404, 410]);
const SAME_IP_ERRORS = new Set(["same_ip", "ip_not_changed"]);

/** What a rotation does with one answer of the link. */
export type AnswerAction =
  | { kind: "await_new_ip" }
  | { kind: "read_once" }
  | { kind: "call_again" }
  | { kind: "stop"; reason: StopReason }
  | { kind: "fail"; status: number }
  | { kind: "unreachable"; detail: string };

export function classifyAnswer(answer: LinkAnswer, sinceFirstCallMs: number): AnswerAction {
  if (answer.kind === "unreachable") return { kind: "unreachable", detail: answer.detail };
  const { status, error } = answer;
  if (status >= 200 && status < 300) return { kind: "await_new_ip" };
  if (status >= 300 && status < 400) return { kind: "stop", reason: { kind: "link_redirect", status } };
  if (REJECTED.has(status)) return { kind: "stop", reason: { kind: "link_rejected", status } };
  if (status === 504 && error === "change_timeout" && sinceFirstCallMs < LINK_ANSWER_LIMIT_MS) {
    return { kind: "call_again" };
  }
  if (error !== null && SAME_IP_ERRORS.has(error)) return { kind: "read_once" };
  return { kind: "fail", status };
}

export function nextReadPause(previousMs: number | null): number {
  return previousMs === null ? READ_RETRY_FIRST_MS : Math.min(previousMs * 2, READ_RETRY_MAX_MS);
}

/**
 * The stop that the last records of this run call for: three failures of the same
 * kind in a row, or the very first rotation of a test without a new IP (screen 1b).
 */
export function stopAfter(runRecords: readonly RotationRecord[], resumed: boolean): StopReason | null {
  const last = runRecords[runRecords.length - 1];
  if (last?.failure == null) return null;
  if (last.failure.kind === "no_new_ip") {
    return last.n === 1 && !resumed ? { kind: "first_rotation_no_new_ip" } : null;
  }
  if (runRecords.length < FAILURES_TO_STOP) return null;
  const streak = runRecords.slice(-FAILURES_TO_STOP);
  if (!streak.every((r) => r.failure?.kind === last.failure?.kind)) return null;
  const since = streak[0]?.at ?? last.at;
  switch (last.failure.kind) {
    case "link_unreachable":
      return { kind: "link_unreachable", since };
    case "socks5_unreachable":
      return { kind: "socks5_unreachable", since };
    case "link_error":
      return { kind: "link_failing", status: last.failure.status, since };
  }
}
