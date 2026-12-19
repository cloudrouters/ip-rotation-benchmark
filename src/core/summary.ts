import type { RepeatedIp, RotationRecord, Summary } from "./types.js";

const HOUR_MS = 3_600_000;

/** Nearest-rank percentile of an ascending list. */
function percentile(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.max(rank, 1) - 1] ?? null;
}

/**
 * Metrics of screens 2 and 4. `activeMs` is the test time without pauses;
 * the start IP counts as a unique IP, seen "before the test" (rotation 0).
 */
export function summarize(records: readonly RotationRecord[], activeMs: number, startIp: string): Summary {
  const byNumber = [...records].sort((a, b) => a.n - b.n);
  const successful = byNumber.filter((r) => r.outcome !== "failed" && r.ip !== null);
  const repeats = successful.filter((r) => r.outcome === "repeat").length;

  const sightings = new Map<string, number[]>([[startIp, [0]]]);
  for (const { ip, n } of successful) {
    if (ip === null) continue;
    const list = sightings.get(ip);
    if (list === undefined) sightings.set(ip, [n]);
    else list.push(n);
  }

  const repeatedIps: RepeatedIp[] = [...sightings]
    .filter(([, seenAt]) => seenAt.length > 1)
    .map(([ip, seenAt]) => ({ ip, seenAt }))
    .sort((a, b) => b.seenAt.length - a.seenAt.length || (a.seenAt[0] ?? 0) - (b.seenAt[0] ?? 0));

  const times = successful.map((r) => r.changeMs);
  const sorted = [...times].sort((a, b) => a - b);
  const avg = times.length === 0 ? null : times.reduce((s, t) => s + t, 0) / times.length;

  return {
    totalRequests: byNumber.length,
    successful: successful.length,
    failed: byNumber.length - successful.length,
    uniqueIps: sightings.size,
    repeats,
    repeatShare: successful.length === 0 ? 0 : repeats / successful.length,
    maxNewIpsPerHour: activeMs > 0 ? Math.round(successful.length / (activeMs / HOUR_MS)) : null,
    firstChangeMs: times[0] ?? null,
    avgChangeMs: avg,
    p50Ms: percentile(sorted, 50),
    p90Ms: percentile(sorted, 90),
    p95Ms: percentile(sorted, 95),
    p99Ms: percentile(sorted, 99),
    activeMs,
    repeatedIps,
  };
}
