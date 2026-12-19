import type { RotationCount } from "../core/types.js";

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

export interface RawArgs {
  socks5?: string;
  link?: string;
  rotations?: string;
  help?: true;
}

const FLAGS = { "--socks5": "socks5", "--link": "link", "--rotations": "rotations" } as const;

export const USAGE = `Usage: ip-rotation-benchmark --socks5 login:password@host:port --link <IP change link> --rotations 10|50|100|500|no-limit

Calls the IP change link, then reads the exit IP through SOCKS5 until it changes,
for the given number of rotations. A field that is not given is asked for.
`;

export function parseArgs(argv: readonly string[]): Parsed<RawArgs> {
  const value: RawArgs = {};
  const rest = [...argv];
  for (let arg = rest.shift(); arg !== undefined; arg = rest.shift()) {
    if (arg === "--help" || arg === "-h") {
      value.help = true;
      continue;
    }
    if (!(arg in FLAGS)) return { ok: false, error: `Unknown argument: ${arg}` };
    const next = rest.shift();
    if (next === undefined) return { ok: false, error: `${arg} needs a value.` };
    value[FLAGS[arg as keyof typeof FLAGS]] = next;
  }
  return { ok: true, value };
}

const SOCKS5_ERROR = "SOCKS5 must look like login:password@host:port.";

/** Accepts `login:password@host:port` with or without a socks5 scheme; names resolve on the proxy (socks5h). */
export function parseSocks5(input: string): Parsed<string> {
  const text = input.trim();
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `socks5h://${text}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return { ok: false, error: SOCKS5_ERROR };
  }
  const port = Number(url.port);
  if (!["socks5:", "socks5h:"].includes(url.protocol) || url.hostname === "" || !Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, error: SOCKS5_ERROR };
  }
  if (url.pathname !== "" && url.pathname !== "/") return { ok: false, error: SOCKS5_ERROR };
  const auth = url.username === "" ? "" : `${url.username}${url.password === "" ? "" : `:${url.password}`}@`;
  return { ok: true, value: `socks5h://${auth}${url.host}` };
}

const LINK_ERROR = "The IP change link must be an http or https URL.";

export function parseLink(input: string): Parsed<string> {
  const text = input.trim();
  try {
    const url = new URL(text);
    if ((url.protocol === "http:" || url.protocol === "https:") && url.hostname !== "") return { ok: true, value: text };
  } catch {
    // Falls through to the error.
  }
  return { ok: false, error: LINK_ERROR };
}

const ROTATIONS: Record<string, RotationCount> = { "10": 10, "50": 50, "100": 100, "500": 500, "no-limit": "infinite" };

export function parseRotations(input: string): Parsed<RotationCount> {
  const value = ROTATIONS[input.trim()];
  return value === undefined ? { ok: false, error: "Rotations must be 10, 50, 100, 500 or no-limit." } : { ok: true, value };
}

export function maskSocks5(socks5Url: string): string {
  const url = new URL(socks5Url);
  if (url.password !== "") url.password = "***";
  return url.toString().replace(/\/$/, "");
}

/** The link is a secret: long path parts keep only their last three characters; the query is hidden. */
export function maskLink(link: string): string {
  const url = new URL(link);
  const path = url.pathname
    .split("/")
    .map((part) => (part.length >= 12 ? `…${part.slice(-3)}` : part))
    .join("/");
  return `${url.protocol}//${url.host}${path}${url.search === "" ? "" : "?…"}`;
}
