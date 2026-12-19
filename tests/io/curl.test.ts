import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildIpReadRequest, buildLinkRequest, configLine, parseWriteOut, runCurl } from "../../src/io/curl.js";
import { createNodeIo } from "../../src/io/node-io.js";

const SOCKS = "socks5h://user:secret-pass@203.0.113.9:1080";
const LINK = "https://example.com/api/ip/SECRETTOKEN0123456789abcd";
const UA = "ip-rotation-benchmark/1.0.0";

describe("configLine", () => {
  it("quotes and escapes a value for a curl config read from stdin", () => {
    expect(configLine("url", 'https://e.com/a"b\\c')).toBe('url = "https://e.com/a\\"b\\\\c"\n');
  });

  it.each(["a\nb", "a\rb", "a\u0000b"])("refuses control characters (%j)", (value) => {
    expect(() => configLine("url", value)).toThrow();
  });
});

describe("buildLinkRequest", () => {
  it.each([
    ["linux", "curl"],
    ["darwin", "curl"],
    ["win32", "curl.exe"],
  ] as const)("on %s runs %s; the link goes through stdin, never argv", (platform, command) => {
    const req = buildLinkRequest({ url: LINK, userAgent: UA, platform });
    expect(req.command).toBe(command);
    expect(req.args[0]).toBe("-q");
    expect(req.args.join(" ")).not.toContain("SECRETTOKEN");
    expect(req.stdin).toBe(`url = "${LINK}"\n`);
    expect(req.args).toEqual([
      "-q",
      "--silent",
      "--show-error",
      "--config",
      "-",
      "--request",
      "GET",
      "--max-redirs",
      "0",
      "--proto",
      "=http,https",
      "--noproxy",
      "*",
      "--max-time",
      "960",
      "--user-agent",
      UA,
      "--output",
      "-",
      "--write-out",
      "\\n%{http_code} %{remote_ip}",
    ]);
  });

  it("adds the caller's extra arguments (for example --resolve) before the config", () => {
    const req = buildLinkRequest({ url: LINK, userAgent: UA, platform: "linux", extraArgs: ["--resolve", "example.com:443:203.0.113.20"] });
    expect(req.args.slice(0, 7)).toEqual(["-q", "--silent", "--show-error", "--resolve", "example.com:443:203.0.113.20", "--config", "-"]);
  });
});

describe("buildIpReadRequest", () => {
  it("reads through SOCKS5 with 10 s limits; the SOCKS5 password goes through stdin", () => {
    const req = buildIpReadRequest({ socks5Url: SOCKS, serviceUrl: "https://api.ipify.org", userAgent: UA, platform: "linux" });
    expect(req.args.join(" ")).not.toContain("secret-pass");
    expect(req.stdin).toBe(`proxy = "${SOCKS}"\nurl = "https://api.ipify.org"\n`);
    expect(req.args).toEqual([
      "-q",
      "--silent",
      "--show-error",
      "--config",
      "-",
      "--proto",
      "=https",
      "--max-redirs",
      "0",
      "--connect-timeout",
      "10",
      "--max-time",
      "10",
      "--user-agent",
      UA,
      "--output",
      "-",
      "--write-out",
      "\\n%{http_code} %{remote_ip}",
    ]);
  });
});

describe("parseWriteOut", () => {
  it("takes the code and address from the last line and leaves the body", () => {
    expect(parseWriteOut('{"ok":true}\n200 203.0.113.20')).toEqual({ body: '{"ok":true}', status: 200, remoteIp: "203.0.113.20" });
    expect(parseWriteOut("line1\nline2\n504 203.0.113.20")).toEqual({ body: "line1\nline2", status: 504, remoteIp: "203.0.113.20" });
    expect(parseWriteOut("\n000 ")).toEqual({ body: "", status: 0, remoteIp: "" });
  });

  it("returns null when the last line is not ours", () => {
    expect(parseWriteOut("garbage")).toBeNull();
  });
});

describe("curl against a local HTTP server", () => {
  let server: Server;
  let base = "";
  let redirectTargetHits = 0;

  beforeAll(async () => {
    server = createServer((req, res) => {
      switch (req.url) {
        case "/ok":
          res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true,"ip":"203.0.113.7"}');
          return;
        case "/timeout":
          res.writeHead(504, { "content-type": "application/json" }).end('{"ok":false,"error":"change_timeout"}');
          return;
        case "/text":
          res.writeHead(503).end("Service Unavailable");
          return;
        case "/redirect":
          res.writeHead(302, { location: "/target" }).end();
          return;
        case "/target":
          redirectTargetHits++;
          res.writeHead(200).end("target");
          return;
        case "/big":
          res.writeHead(200).end("x".repeat(1024 * 1024));
          return;
        case "/ua":
          res.writeHead(200).end(req.headers["user-agent"] ?? "");
          return;
        default:
          res.writeHead(404).end();
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  });

  afterAll(() => new Promise<void>((resolve) => server.close(() => { resolve(); })));

  const io = () => createNodeIo({ socks5Url: SOCKS, userAgent: UA });
  const signal = () => new AbortController().signal;

  it("2xx: the code, no error", async () => {
    expect(await io().changeIp(`${base}/ok`, signal())).toEqual({ kind: "answer", status: 200, error: null, remoteIp: "127.0.0.1" });
  });

  it("an error answer: the code and the `error` field", async () => {
    expect(await io().changeIp(`${base}/timeout`, signal())).toEqual({ kind: "answer", status: 504, error: "change_timeout", remoteIp: "127.0.0.1" });
  });

  it("a body that is not JSON: the code, no error", async () => {
    expect(await io().changeIp(`${base}/text`, signal())).toEqual({ kind: "answer", status: 503, error: null, remoteIp: "127.0.0.1" });
  });

  it("a redirect is not followed", async () => {
    expect(await io().changeIp(`${base}/redirect`, signal())).toEqual({ kind: "answer", status: 302, error: null, remoteIp: "127.0.0.1" });
    expect(redirectTargetHits).toBe(0);
  });

  it("a huge body still gives the code", async () => {
    expect(await io().changeIp(`${base}/big`, signal())).toEqual({ kind: "answer", status: 200, error: null, remoteIp: "127.0.0.1" });
  });

  it("gives the address curl connected to, for a caller that pinned it with --resolve", async () => {
    const port = new URL(base).port;
    const pinned = createNodeIo({ socks5Url: SOCKS, userAgent: UA, linkExtraArgs: ["--resolve", `pinned.test:${port}:127.0.0.1`] });
    expect(await pinned.changeIp(`http://pinned.test:${port}/ok`, signal())).toEqual({ kind: "answer", status: 200, error: null, remoteIp: "127.0.0.1" });
  });

  it("sends our User-Agent", async () => {
    const r = await runCurl(buildLinkRequest({ url: `${base}/ua`, userAgent: UA, platform: process.platform }), signal());
    expect(r.exitCode).toBe(0);
    expect(parseWriteOut(r.stdout)?.body).toBe(UA);
  });

  it("no server: unreachable with the curl exit code", async () => {
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const port = (closed.address() as AddressInfo).port;
    await new Promise<void>((resolve) => closed.close(() => { resolve(); }));
    expect(await io().changeIp(`http://127.0.0.1:${String(port)}/ok`, signal())).toEqual({ kind: "unreachable", detail: "curl exit 7" });
  });

  it("abort kills curl and rejects with the reason", async () => {
    const hang = createServer(() => { /* never answers */ });
    await new Promise<void>((resolve) => hang.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${String((hang.address() as AddressInfo).port)}/`;
    const ctrl = new AbortController();
    const reason = new Error("stop");
    const p = io().changeIp(url, ctrl.signal);
    setTimeout(() => { ctrl.abort(reason); }, 200);
    await expect(p).rejects.toBe(reason);
    hang.closeAllConnections();
    await new Promise<void>((resolve) => hang.close(() => { resolve(); }));
  });
});
