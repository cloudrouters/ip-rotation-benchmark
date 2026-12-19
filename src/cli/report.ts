import type { RotationCount, RotationRecord, StopReason, Summary, TestEvent } from "../core/types.js";

const row = (n: string, ip: string, outcome: string, change: string, time: string): string =>
  `${n.padStart(8)}  ${ip.padEnd(15)}  ${outcome.padEnd(24)}  ${change.padStart(11)}  ${time}`.trimEnd();

const clock = (at: number): string => new Date(at).toTimeString().slice(0, 8);
const hhmm = (at: number): string => clock(at).slice(0, 5);

/** Time of one change: tenths of a second under a minute, then minutes and seconds. */
export function formatChange(ms: number): string {
  const tenths = Math.round(ms / 100);
  if (tenths < 600) return `${(tenths / 10).toFixed(1)} s`;
  const seconds = Math.round(ms / 1000);
  const min = Math.floor(seconds / 60);
  const sec = seconds % 60;
  return sec === 0 ? `${String(min)} min` : `${String(min)} min ${String(sec)} s`;
}

/** Total time: seconds under a minute, minutes under an hour, then hours and minutes. */
export function formatTotal(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${String(seconds)} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${String(minutes)} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${String(h)} h` : `${String(h)} h ${String(m)} min`;
}

export const HEADER = row("Rotation", "IP", "", "Change time", "Time");

export function formatStart(event: Extract<TestEvent, { type: "start" }>): string {
  return row("Start", event.ip, "", "N/A", clock(event.at));
}

function outcomeText(r: RotationRecord): string {
  if (r.outcome === "repeat") return r.firstSeenAt === 0 ? "Same IP as before test" : `Same IP as rotation ${String(r.firstSeenAt)}`;
  switch (r.failure?.kind) {
    case undefined:
      return "";
    case "no_new_ip":
      return "No new IP within 5 min";
    case "link_error":
      return `Link failed (HTTP ${String(r.failure.status)})`;
    case "link_unreachable":
      return "Can’t reach the link";
    case "socks5_unreachable":
      return "SOCKS5 not responding";
  }
}

export function formatRotation(r: RotationRecord): string {
  return row(String(r.n), r.ip ?? "N/A", outcomeText(r), formatChange(r.changeMs), clock(r.at));
}

function stopText(reason: StopReason): string {
  switch (reason.kind) {
    case "socks5_unreachable":
      return `Can’t connect through SOCKS5 since ${hhmm(reason.since)}. Check that it is online.`;
    case "link_unreachable":
      return `Can’t reach the IP change link since ${hhmm(reason.since)}. Check that it works.`;
    case "link_rejected":
      return `The IP change link was rejected (HTTP ${String(reason.status)}). Check the link.`;
    case "link_redirect":
      return "The IP change link redirects to another address. Fix the link.";
    case "link_failing":
      return `The IP change link keeps failing (HTTP ${String(reason.status)}) since ${hhmm(reason.since)}. Check that it works.`;
    case "first_rotation_no_new_ip":
      return "This link didn’t change the IP in 5 minutes. Check the link.";
  }
}

export function formatStop(reason: StopReason, done: number, total: RotationCount): string {
  const at = total === "infinite" ? `Stopped at ${String(done)}.` : `Stopped at ${String(done)} of ${String(total)}.`;
  return `${at} ${stopText(reason)}`;
}

const orNa = (ms: number | null): string => (ms === null ? "N/A" : formatChange(ms));

/** The result of screen 4: headline, metrics, Summary, Time to new IP, Repeated IPs. */
export function formatResult(s: Summary): string {
  const lines = [
    `${String(Math.round(s.repeatShare * 100))}% of new IPs were repeats: ${String(s.repeats)} of ${String(s.successful)}.`,
    `${"Unique IPs".padEnd(16)}${String(s.uniqueIps)}`,
    `${"Avg. IP change".padEnd(16)}${orNa(s.avgChangeMs)}`,
    `${"Total time".padEnd(16)}${formatTotal(s.activeMs)}`,
    "",
    "Summary",
    ...(
      [
        ["Total requests", String(s.totalRequests)],
        ["Successful rotations", String(s.successful)],
        ["Failed rotations", String(s.failed)],
        ["Unique IP addresses", String(s.uniqueIps)],
        ["Repeated IPs", String(s.repeats)],
        ["Repeated IP share", `${(s.repeatShare * 100).toFixed(1)}%`],
        ["Max new IPs per hour", s.maxNewIpsPerHour === null ? "N/A" : String(s.maxNewIpsPerHour)],
      ] as const
    ).map(([label, value]) => `  ${label.padEnd(22)}${value}`),
    "",
    "Time to new IP",
    ...(
      [
        ["First new IP", orNa(s.firstChangeMs)],
        ["Average", orNa(s.avgChangeMs)],
        ["P50", orNa(s.p50Ms)],
        ["P90", orNa(s.p90Ms)],
        ["P95", orNa(s.p95Ms)],
        ["P99", orNa(s.p99Ms)],
        ["Since test start", formatTotal(s.activeMs)],
      ] as const
    ).map(([label, value]) => `  ${label.padEnd(18)}${value}`),
  ];
  if (s.repeatedIps.length > 0) {
    lines.push("", "Repeated IPs", `  ${"IP".padEnd(17)}Seen at rotations`);
    for (const r of s.repeatedIps) {
      lines.push(`  ${r.ip.padEnd(17)}${r.seenAt.map((n) => (n === 0 ? "before test" : String(n))).join(", ")}`);
    }
  }
  return lines.join("\n");
}
