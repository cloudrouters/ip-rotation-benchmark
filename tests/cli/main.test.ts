import { describe, expect, it } from "vitest";
import { runCli, type CliDeps } from "../../src/cli/main.js";
import type { Io } from "../../src/core/types.js";
import { answer, fakeIo, ok, unreachable } from "../helpers/fake-io.js";
import { VERSION } from "../../src/version.js";

const SOCKS = "user:secret@203.0.113.9:1080";
const LINK = "https://example.com/api/ip/AbCdEfGhIjKlMnOpQrStUvWxRzg";

function deps(io: Io, extra: Partial<CliDeps> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const prompts: string[] = [];
  const d: CliDeps = {
    createIo: () => io,
    write: (s) => { out.push(s); },
    writeError: (s) => { err.push(s); },
    prompt: (q) => { prompts.push(q); return Promise.resolve(""); },
    signal: new AbortController().signal,
    ...extra,
  };
  return { d, out, err, prompts, text: () => out.join("") };
}

function tenRotations() {
  const change = [];
  const read = [ok("203.0.113.1")];
  let prev = "203.0.113.1";
  for (let k = 1; k <= 10; k++) {
    const ip = `203.0.113.${String(k + 1)}`;
    change.push(answer(200));
    read.push(ok(prev), ok(ip));
    prev = ip;
  }
  return fakeIo({ change, read });
}

describe("runCli", () => {
  it("prints the masked inputs, a line per rotation and the result of screen 4; exit 0", async () => {
    const t = deps(tenRotations());
    const code = await runCli(["--socks5", SOCKS, "--link", LINK, "--rotations", "10"], t.d);
    expect(code).toBe(0);
    expect(t.text().split("\n")).toEqual([
      `IP rotation benchmark ${VERSION}`,
      "SOCKS5:    socks5h://user:***@203.0.113.9:1080",
      "Link:      https://example.com/api/ip/…Rzg",
      "Rotations: 10",
      "",
      "Rotation  IP                                         Change time  Time",
      "   Start  203.0.113.1                                        N/A  14:02:00",
      "       1  203.0.113.2                                      6.0 s  14:02:06",
      "       2  203.0.113.3                                      6.0 s  14:02:12",
      "       3  203.0.113.4                                      6.0 s  14:02:18",
      "       4  203.0.113.5                                      6.0 s  14:02:24",
      "       5  203.0.113.6                                      6.0 s  14:02:30",
      "       6  203.0.113.7                                      6.0 s  14:02:36",
      "       7  203.0.113.8                                      6.0 s  14:02:42",
      "       8  203.0.113.9                                      6.0 s  14:02:48",
      "       9  203.0.113.10                                     6.0 s  14:02:54",
      "      10  203.0.113.11                                     6.0 s  14:03:00",
      "",
      "0% of new IPs were repeats: 0 of 10.",
      "Unique IPs      11",
      "Avg. IP change  6.0 s",
      "Total time      1 min",
      "",
      "Summary",
      "  Total requests        10",
      "  Successful rotations  10",
      "  Failed rotations      0",
      "  Unique IP addresses   11",
      "  Repeated IPs          0",
      "  Repeated IP share     0.0%",
      "  Max new IPs per hour  595",
      "",
      "Time to new IP",
      "  First new IP      6.0 s",
      "  Average           6.0 s",
      "  P50               6.0 s",
      "  P90               6.0 s",
      "  P95               6.0 s",
      "  P99               6.0 s",
      "  Since test start  1 min",
      "",
    ]);
    expect(t.text()).not.toContain("secret");
    expect(t.text()).not.toContain("AbCdEfGh");
  });

  it("asks for missing fields", async () => {
    const answers = [SOCKS, LINK, "10"];
    const t = deps(tenRotations(), { prompt: (q) => { t.prompts.push(q); return Promise.resolve(answers.shift() ?? ""); } });
    const code = await runCli([], t.d);
    expect(code).toBe(0);
    expect(t.prompts).toEqual(["SOCKS5 (login:password@host:port): ", "IP change link: ", "Rotations (10, 50, 100, 500, no-limit): "]);
  });

  it("a wrong field: the reason and exit 2, nothing runs", async () => {
    const io = fakeIo({});
    const t = deps(io);
    const code = await runCli(["--socks5", SOCKS, "--link", LINK, "--rotations", "7"], t.d);
    expect(code).toBe(2);
    expect(t.err.join("")).toBe("Rotations must be 10, 50, 100, 500 or no-limit.\n");
    expect(io.log).toEqual([]);
  });

  it("--help prints the usage and exits 0", async () => {
    const t = deps(fakeIo({}));
    expect(await runCli(["--help"], t.d)).toBe(0);
    expect(t.text()).toContain("--socks5");
    expect(t.text()).toContain("--rotations 10|50|100|500|no-limit");
  });

  it("a stop prints its reason and no result; exit 1", async () => {
    const io = fakeIo({ read: [ok("203.0.113.1")], change: [unreachable(), unreachable(), unreachable()] });
    const t = deps(io);
    const code = await runCli(["--socks5", SOCKS, "--link", LINK, "--rotations", "100"], t.d);
    expect(code).toBe(1);
    const lines = t.text().split("\n");
    expect(lines.slice(-3)).toEqual([
      "",
      "Stopped at 3 of 100. Can’t reach the IP change link since 14:02. Check that it works.",
      "",
    ]);
    expect(t.text()).not.toContain("Summary");
  });

  it("Ctrl+C: interrupted without a result; exit 130", async () => {
    const ctrl = new AbortController();
    const io = fakeIo({
      read: [ok("203.0.113.1")],
      change: [{ ...answer(200), onCall: () => { ctrl.abort(new Error("SIGINT")); } }],
    });
    const t = deps(io, { signal: ctrl.signal });
    const code = await runCli(["--socks5", SOCKS, "--link", LINK, "--rotations", "10"], t.d);
    expect(code).toBe(130);
    expect(t.text().endsWith("\nInterrupted.\n")).toBe(true);
    expect(t.text()).not.toContain("Summary");
  });

  it("No limit shows rotations without a total", async () => {
    const io = fakeIo({ read: [ok("203.0.113.1")], change: [answer(403)] });
    const t = deps(io);
    const code = await runCli(["--socks5", SOCKS, "--link", LINK, "--rotations", "no-limit"], t.d);
    expect(code).toBe(1);
    expect(t.text()).toContain("Rotations: no limit\n");
    expect(t.text()).toContain("Stopped at 0. The IP change link was rejected (HTTP 403). Check the link.\n");
  });
});
