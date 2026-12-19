import { describe, expect, it } from "vitest";
import { IP_SERVICES, createIpReader, parseIpv4 } from "../../src/io/ip-services.js";

describe("parseIpv4", () => {
  it.each([
    ["203.0.113.5", "203.0.113.5"],
    ["203.0.113.5\n", "203.0.113.5"],
    ["  203.0.113.5  ", "203.0.113.5"],
    ['"203.0.113.5"', "203.0.113.5"],
    ['"203.0.113.5"\n', "203.0.113.5"],
    ["0.0.0.0", "0.0.0.0"],
    ["255.255.255.255", "255.255.255.255"],
  ])("accepts %j", (body, ip) => {
    expect(parseIpv4(body)).toBe(ip);
  });

  it.each([
    "",
    "<html><body>203.0.113.5</body></html>",
    '{"ip":"203.0.113.5"}',
    "256.1.1.1",
    "203.0.113",
    "203.0.113.5.6",
    "01.2.3.4",
    "2001:db8::1",
    "203.0.113.5 203.0.113.6",
    "Moved to another site",
  ])("rejects %j", (body) => {
    expect(parseIpv4(body)).toBeNull();
  });
});

describe("IP_SERVICES", () => {
  it("are three services that answer a bare IPv4 over HTTPS", () => {
    expect(IP_SERVICES).toEqual([
      "https://api.ipify.org",
      "https://ipv4.icanhazip.com",
      "https://yandex.ru/internet/api/v0/ip",
    ]);
  });
});

describe("createIpReader", () => {
  const signal = new AbortController().signal;

  function fetcher(answers: Record<string, ({ ok: true; body: string } | { ok: false; detail: string })[]>) {
    const calls: string[] = [];
    const fetchText = (url: string) => {
      calls.push(url);
      const next = answers[url]?.shift();
      if (next === undefined) throw new Error(`no answer left for ${url}`);
      return Promise.resolve(next);
    };
    return { calls, fetchText };
  }

  it("keeps to the service that answered", async () => {
    const f = fetcher({ a: [{ ok: true, body: "203.0.113.1" }, { ok: true, body: "203.0.113.2" }] });
    const read = createIpReader(f.fetchText, ["a", "b", "c"]);
    expect(await read(signal)).toEqual({ ok: true, ip: "203.0.113.1" });
    expect(await read(signal)).toEqual({ ok: true, ip: "203.0.113.2" });
    expect(f.calls).toEqual(["a", "a"]);
  });

  it("one attempt per read; a failed service hands over to the next for the following read", async () => {
    const f = fetcher({
      a: [{ ok: false, detail: "curl exit 28" }, { ok: true, body: "203.0.113.4" }],
      b: [{ ok: true, body: "203.0.113.2" }, { ok: true, body: "<html>" }],
      c: [{ ok: false, detail: "curl exit 7" }],
    });
    const read = createIpReader(f.fetchText, ["a", "b", "c"]);
    expect(await read(signal)).toEqual({ ok: false, detail: "a: curl exit 28" });
    expect(await read(signal)).toEqual({ ok: true, ip: "203.0.113.2" });
    expect(await read(signal)).toEqual({ ok: false, detail: "b: answer is not an IPv4 address" });
    expect(await read(signal)).toEqual({ ok: false, detail: "c: curl exit 7" });
    expect(await read(signal)).toEqual({ ok: true, ip: "203.0.113.4" });
    expect(f.calls).toEqual(["a", "b", "b", "c", "a"]);
  });
});
