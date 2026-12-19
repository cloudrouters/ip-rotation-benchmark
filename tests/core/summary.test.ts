import { describe, expect, it } from "vitest";
import { summarize } from "../../src/core/summary.js";
import type { RotationRecord } from "../../src/core/types.js";

const AT = Date.UTC(2026, 11, 17, 14, 2, 0);

const ok = (n: number, ip: string, changeMs: number, firstSeenAt: number | null = null): RotationRecord => ({
  n,
  at: AT + n * 60_000,
  changeMs,
  outcome: firstSeenAt === null ? "new" : "repeat",
  ip,
  firstSeenAt,
  failure: null,
});

const noNewIp = (n: number): RotationRecord => ({
  n,
  at: AT + n * 60_000,
  changeMs: 305_000,
  outcome: "failed",
  ip: null,
  firstSeenAt: null,
  failure: { kind: "no_new_ip" },
});

// Expected values below are counted by hand.
const SET_A: RotationRecord[] = [
  ok(1, "203.0.113.2", 10_000),
  ok(2, "203.0.113.3", 20_000),
  ok(3, "203.0.113.2", 30_000, 1),
  noNewIp(4),
  ok(5, "203.0.113.1", 40_000, 0),
  ok(6, "203.0.113.4", 50_000),
];

describe("summarize", () => {
  it("counts a mixed run", () => {
    expect(summarize(SET_A, 30 * 60_000, "203.0.113.1")).toEqual({
      totalRequests: 6,
      successful: 5,
      failed: 1,
      uniqueIps: 4,
      repeats: 2,
      repeatShare: 0.4,
      maxNewIpsPerHour: 10,
      firstChangeMs: 10_000,
      avgChangeMs: 30_000,
      p50Ms: 30_000,
      p90Ms: 50_000,
      p95Ms: 50_000,
      p99Ms: 50_000,
      activeMs: 30 * 60_000,
      repeatedIps: [
        { ip: "203.0.113.1", seenAt: [0, 5] },
        { ip: "203.0.113.2", seenAt: [1, 3] },
      ],
    });
  });

  it("an empty run: the start IP is the only unique one, no times", () => {
    expect(summarize([], 0, "203.0.113.1")).toEqual({
      totalRequests: 0,
      successful: 0,
      failed: 0,
      uniqueIps: 1,
      repeats: 0,
      repeatShare: 0,
      maxNewIpsPerHour: null,
      firstChangeMs: null,
      avgChangeMs: null,
      p50Ms: null,
      p90Ms: null,
      p95Ms: null,
      p99Ms: null,
      activeMs: 0,
      repeatedIps: [],
    });
  });

  it("only failed rotations: no times, zero share", () => {
    const s = summarize([noNewIp(1), noNewIp(2)], 600_000, "203.0.113.1");
    expect(s).toMatchObject({ successful: 0, failed: 2, repeatShare: 0, avgChangeMs: null, maxNewIpsPerHour: 0 });
  });

  it("max new IPs per hour comes from the time without pauses: 99 in 64 minutes is 93", () => {
    const recs = Array.from({ length: 99 }, (_, i) => ok(i + 1, `198.51.100.${String(i)}`, 38_000));
    expect(summarize(recs, 64 * 60_000, "203.0.113.1").maxNewIpsPerHour).toBe(93);
  });

  it("100 in 64 minutes is 94", () => {
    const recs = Array.from({ length: 100 }, (_, i) => ok(i + 1, `198.51.100.${String(i)}`, 38_000));
    expect(summarize(recs, 64 * 60_000, "203.0.113.1").maxNewIpsPerHour).toBe(94);
  });

  it("percentiles are nearest-rank over successful rotations", () => {
    const recs = Array.from({ length: 20 }, (_, i) => ok(i + 1, `198.51.100.${String(i)}`, (i + 1) * 1000));
    const s = summarize(recs, 3_600_000, "203.0.113.1");
    expect([s.p50Ms, s.p90Ms, s.p95Ms, s.p99Ms]).toEqual([10_000, 18_000, 19_000, 20_000]);
    expect(s.firstChangeMs).toBe(1000);
    expect(s.avgChangeMs).toBe(10_500);
  });

  it("repeated IPs: more sightings first, then the one seen first", () => {
    const recs = [
      ok(1, "203.0.113.42", 1000, 0),
      ok(2, "203.0.113.77", 1000),
      ok(3, "203.0.113.142", 1000),
      ok(4, "203.0.113.142", 1000, 3),
      ok(5, "203.0.113.77", 1000, 2),
      ok(6, "203.0.113.77", 1000, 2),
    ];
    expect(summarize(recs, 60_000, "203.0.113.42").repeatedIps).toEqual([
      { ip: "203.0.113.77", seenAt: [2, 5, 6] },
      { ip: "203.0.113.42", seenAt: [0, 1] },
      { ip: "203.0.113.142", seenAt: [3, 4] },
    ]);
  });

  it("the order of records does not matter", () => {
    const shuffled = [SET_A[5], SET_A[0], SET_A[3], SET_A[2], SET_A[4], SET_A[1]] as RotationRecord[];
    expect(summarize(shuffled, 30 * 60_000, "203.0.113.1")).toEqual(summarize(SET_A, 30 * 60_000, "203.0.113.1"));
  });
});
