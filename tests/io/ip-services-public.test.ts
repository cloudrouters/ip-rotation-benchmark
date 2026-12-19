import { describe, expect, it } from "vitest";
import { createIpReader } from "../../src/io/ip-services.js";

// A service that answers from inside a network (a cache, a proxy) can return an
// address that is not the exit IP: such an answer is a failed read, not an IP.
describe("createIpReader refuses addresses that cannot be an exit IP", () => {
  const signal = new AbortController().signal;

  it.each([
    "127.0.0.1",
    "127.0.12.34",
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "100.64.0.1",
    "100.127.255.255",
    "169.254.1.1",
    "0.0.0.0",
    "0.1.2.3",
    "224.0.0.1",
    "255.255.255.255",
  ])("%s", async (ip) => {
    const read = createIpReader(() => Promise.resolve({ ok: true, body: ip }), ["a", "b"]);
    expect(await read(signal)).toEqual({ ok: false, detail: "a: answer is not a public IPv4 address" });
  });

  it.each(["203.0.113.7", "198.51.100.1", "8.8.8.8", "172.32.0.1", "100.128.0.1", "1.1.1.1"])("accepts %s", async (ip) => {
    const read = createIpReader(() => Promise.resolve({ ok: true, body: ip }), ["a"]);
    expect(await read(signal)).toEqual({ ok: true, ip });
  });
});
