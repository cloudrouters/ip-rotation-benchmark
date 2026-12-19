import { setTimeout as delay } from "node:timers/promises";
import type { Io, LinkAnswer } from "../core/types.js";
import { buildIpReadRequest, buildLinkRequest, parseWriteOut, runCurl, type CurlResult } from "./curl.js";
import { IP_SERVICES, createIpReader } from "./ip-services.js";

export interface NodeIoOptions {
  /** `socks5h://login:password@host:port`: names are resolved by the proxy. */
  socks5Url: string;
  userAgent: string;
  ipServices?: readonly string[];
  platform?: NodeJS.Platform;
  /** The environment of curl; by default the caller's. */
  env?: NodeJS.ProcessEnv;
  /** Extra curl arguments for the link call, such as `--resolve`. */
  linkExtraArgs?: readonly string[];
}

const curlFailure = (res: CurlResult): string =>
  res.timedOut ? "curl timed out" : res.exitCode === null ? `curl did not start: ${res.stderr.trim()}` : `curl exit ${String(res.exitCode)}`;

function errorField(body: string): string | null {
  try {
    const data: unknown = JSON.parse(body);
    if (typeof data === "object" && data !== null && "error" in data && typeof data.error === "string") return data.error;
  } catch {
    // Not JSON: the HTTP code alone says what happened.
  }
  return null;
}

/** The io of the console and of any Node caller: curl for the link and for IP reads. */
export function createNodeIo(o: NodeIoOptions): Io {
  const platform = o.platform ?? process.platform;
  const run = o.env === undefined ? {} : { env: o.env };

  // IP services answer a bare address only to curl-like clients (others may get an HTML page).
  const readUserAgent = `curl/8 ${o.userAgent}`;
  const readIp = createIpReader(async (serviceUrl, signal) => {
    const res = await runCurl(buildIpReadRequest({ socks5Url: o.socks5Url, serviceUrl, userAgent: readUserAgent, platform }), signal, run);
    const out = parseWriteOut(res.stdout);
    if (res.exitCode !== 0 || out === null) return { ok: false, detail: curlFailure(res) };
    if (out.status !== 200) return { ok: false, detail: `HTTP ${String(out.status)}` };
    return { ok: true, body: out.body };
  }, o.ipServices ?? IP_SERVICES);

  return {
    async changeIp(url, signal): Promise<LinkAnswer> {
      const req = buildLinkRequest({ url, userAgent: o.userAgent, platform, ...(o.linkExtraArgs ? { extraArgs: o.linkExtraArgs } : {}) });
      const res = await runCurl(req, signal, run);
      const out = parseWriteOut(res.stdout);
      if (res.exitCode !== 0 || out === null || out.status === 0) {
        return { kind: "unreachable", detail: curlFailure(res) };
      }
      return { kind: "answer", status: out.status, error: errorField(out.body), remoteIp: out.remoteIp };
    },
    readIp,
    now: () => performance.now(),
    wallNow: () => Date.now(),
    sleep: (ms, signal) => delay(ms, undefined, { signal }),
  };
}
