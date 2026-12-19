import { describe, expect, it } from "vitest";
import { formatChange, formatResult, formatRotation, formatStart, formatStop, formatTotal, HEADER } from "../../src/cli/report.js";
import { summarize } from "../../src/core/summary.js";
import type { RotationRecord, StopReason } from "../../src/core/types.js";

const AT = Date.UTC(2026, 11, 17, 14, 24, 10);

const rec = (extra: Partial<RotationRecord>): RotationRecord => ({
  n: 35, at: AT, changeMs: 40_500, outcome: "new", ip: "203.0.113.134", firstSeenAt: null, failure: null, ...extra,
});

describe("durations", () => {
  it.each([
    [0, "0.0 s"],
    [34_600, "34.6 s"],
    [59_940, "59.9 s"],
    [60_000, "1 min"],
    [65_000, "1 min 5 s"],
    [300_000, "5 min"],
    [305_400, "5 min 5 s"],
  ])("change time %i ms is %j", (ms, text) => {
    expect(formatChange(ms)).toBe(text);
  });

  it.each([
    [12_000, "12 s"],
    [59_999, "59 s"],
    [60_500, "1 min"],
    [24 * 60_000 + 5000, "24 min"],
    [3_600_000, "1 h"],
    [64 * 60_000, "1 h 4 min"],
    [13 * 3_600_000 + 52 * 60_000, "13 h 52 min"],
  ])("total time %i ms is %j", (ms, text) => {
    expect(formatTotal(ms)).toBe(text);
  });
});

describe("lines", () => {
  it("header and start", () => {
    expect(HEADER).toBe("Rotation  IP                                         Change time  Time");
    expect(formatStart({ type: "start", ip: "203.0.113.1", at: Date.UTC(2026, 11, 17, 14, 2, 0), resumed: false })).toBe(
      "   Start  203.0.113.1                                        N/A  14:02:00",
    );
  });

  it("new IP: no outcome text, as on the screen", () => {
    expect(formatRotation(rec({}))).toBe("      35  203.0.113.134                                   40.5 s  14:24:10");
  });

  it("repeat", () => {
    expect(formatRotation(rec({ outcome: "repeat", firstSeenAt: 12 }))).toBe(
      "      35  203.0.113.134    Same IP as rotation 12         40.5 s  14:24:10",
    );
    expect(formatRotation(rec({ outcome: "repeat", firstSeenAt: 0 }))).toBe(
      "      35  203.0.113.134    Same IP as before test         40.5 s  14:24:10",
    );
  });

  it.each([
    [{ kind: "no_new_ip" }, "No new IP within 5 min"],
    [{ kind: "link_error", status: 503 }, "Link failed (HTTP 503)"],
    [{ kind: "link_unreachable", detail: "curl exit 7" }, "Can’t reach the link"],
    [{ kind: "socks5_unreachable", detail: "curl exit 97" }, "SOCKS5 not responding"],
  ] as const)("failed: %j", (failure, text) => {
    expect(formatRotation(rec({ outcome: "failed", ip: null, failure, changeMs: 305_000 }))).toBe(
      `      35  N/A              ${text.padEnd(24)}    5 min 5 s  14:24:10`,
    );
  });
});

describe("stop reasons (texts of screen 3a and 1b)", () => {
  const since = Date.UTC(2026, 11, 17, 14, 27, 31);
  it.each([
    [{ kind: "socks5_unreachable", since }, "Can’t connect through SOCKS5 since 14:27. Check that it is online."],
    [{ kind: "link_unreachable", since }, "Can’t reach the IP change link since 14:27. Check that it works."],
    [{ kind: "link_rejected", status: 403 }, "The IP change link was rejected (HTTP 403). Check the link."],
    [{ kind: "link_redirect", status: 302 }, "The IP change link redirects to another address. Fix the link."],
    [{ kind: "link_failing", status: 503, since }, "The IP change link keeps failing (HTTP 503) since 14:27. Check that it works."],
    [{ kind: "first_rotation_no_new_ip" }, "This link didn’t change the IP in 5 minutes. Check the link."],
  ] satisfies [StopReason, string][])("%j", (reason, text) => {
    expect(formatStop(reason, 38, 100)).toBe(`Stopped at 38 of 100. ${text}`);
  });

  it("without a limit there is no total", () => {
    expect(formatStop({ kind: "link_rejected", status: 401 }, 38, "infinite")).toBe(
      "Stopped at 38. The IP change link was rejected (HTTP 401). Check the link.",
    );
  });
});

describe("result (screen 4)", () => {
  const ok = (n: number, ip: string, changeMs: number, firstSeenAt: number | null = null): RotationRecord => ({
    n, at: AT, changeMs, outcome: firstSeenAt === null ? "new" : "repeat", ip, firstSeenAt, failure: null,
  });
  const records: RotationRecord[] = [
    ok(1, "203.0.113.2", 10_000),
    ok(2, "203.0.113.3", 20_000),
    ok(3, "203.0.113.2", 30_000, 1),
    { n: 4, at: AT, changeMs: 305_000, outcome: "failed", ip: null, firstSeenAt: null, failure: { kind: "no_new_ip" } },
    ok(5, "203.0.113.1", 40_000, 0),
    ok(6, "203.0.113.4", 50_000),
  ];

  it("metrics, summary, time to new IP and repeated IPs", () => {
    expect(formatResult(summarize(records, 30 * 60_000, "203.0.113.1")).split("\n")).toEqual([
      "40% of new IPs were repeats: 2 of 5.",
      "Unique IPs      4",
      "Avg. IP change  30.0 s",
      "Total time      30 min",
      "",
      "Summary",
      "  Total requests        6",
      "  Successful rotations  5",
      "  Failed rotations      1",
      "  Unique IP addresses   4",
      "  Repeated IPs          2",
      "  Repeated IP share     40.0%",
      "  Max new IPs per hour  10",
      "",
      "Time to new IP",
      "  First new IP      10.0 s",
      "  Average           30.0 s",
      "  P50               30.0 s",
      "  P90               50.0 s",
      "  P95               50.0 s",
      "  P99               50.0 s",
      "  Since test start  30 min",
      "",
      "Repeated IPs",
      "  IP               Seen at rotations",
      "  203.0.113.1      before test, 5",
      "  203.0.113.2      1, 3",
    ]);
  });

  it("no successful rotation: N/A instead of times", () => {
    const fourth = records[3];
    if (fourth === undefined) throw new Error("fixture");
    const failed: RotationRecord = { ...fourth, n: 1 };
    const lines = formatResult(summarize([failed], 400_000, "203.0.113.1")).split("\n");
    expect(lines[0]).toBe("0% of new IPs were repeats: 0 of 0.");
    expect(lines).toContain("Avg. IP change  N/A");
    expect(lines).toContain("  P99               N/A");
    expect(lines).toContain("  Max new IPs per hour  0");
  });
});
