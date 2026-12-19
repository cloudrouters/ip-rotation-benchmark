import type { IpRead } from "../core/types.js";

/** Services that answer the caller's IPv4 as a bare string. */
export const IP_SERVICES: readonly string[] = ["https://api.ipify.org", "https://ipv4.icanhazip.com", "https://2ip.io"];

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

/** The IPv4 address in a body that holds nothing else (spaces and one pair of quotes allowed). */
export function parseIpv4(body: string): string | null {
  let text = body.trim();
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) text = text.slice(1, -1);
  return IPV4.test(text) ? text : null;
}

const toNumber = (ip: string): number => ip.split(".").reduce((acc, part) => acc * 256 + Number(part), 0);

/** Ranges an exit IP never comes from: this host, private networks, carrier NAT, link-local, multicast and reserved. */
const NOT_EXIT = [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "224.0.0.0/4",
  "240.0.0.0/4",
].map((cidr) => {
  const [base = "", bits = "32"] = cidr.split("/");
  return { first: toNumber(base), size: 2 ** (32 - Number(bits)) };
});

function canBeExitIp(ip: string): boolean {
  const value = toNumber(ip);
  return !NOT_EXIT.some(({ first, size }) => value >= first && value < first + size);
}

export type FetchText = (url: string, signal: AbortSignal) => Promise<{ ok: true; body: string } | { ok: false; detail: string }>;

/**
 * One attempt per read. The reader keeps to the service that answered and moves
 * to the next one after a failure, so one service down does not fail every read.
 */
export function createIpReader(fetchText: FetchText, services: readonly string[] = IP_SERVICES) {
  if (services.length === 0) throw new RangeError("at least one IP service is needed");
  let current = 0;
  return async (signal: AbortSignal): Promise<IpRead> => {
    const url = services[current] ?? services[0] ?? "";
    const res = await fetchText(url, signal);
    const ip = res.ok ? parseIpv4(res.body) : null;
    if (ip !== null && canBeExitIp(ip)) return { ok: true, ip };
    current = (current + 1) % services.length;
    const why = !res.ok ? res.detail : ip === null ? "answer is not an IPv4 address" : "answer is not a public IPv4 address";
    return { ok: false, detail: `${url}: ${why}` };
  };
}
