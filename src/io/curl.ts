import { spawn } from "node:child_process";

/** Limit of the link's answer: 15 min search + 30 s queue + 30 s margin. */
export const LINK_MAX_TIME_S = 960;
/** Limit of one IP read; reads during a modem reconnect hang until it. */
export const READ_MAX_TIME_S = 10;
/** Kept from stdout; the rest of a large body is dropped. */
const STDOUT_HEAD_BYTES = 64 * 1024;
const STDOUT_TAIL_BYTES = 1024;
/** Kill curl if it outlives its own --max-time by this much. */
const KILL_GRACE_MS = 5000;

const WRITE_OUT = "\\n%{http_code} %{remote_ip}";

export interface CurlRequest {
  command: string;
  args: string[];
  /** A curl config read through `--config -`: the secrets stay out of argv. */
  stdin: string;
  timeoutMs: number;
}

export interface CurlResult {
  /** null when curl did not start or was killed after its time limit (`timedOut`). */
  exitCode: number | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
}

const curlCommand = (platform: NodeJS.Platform): string => (platform === "win32" ? "curl.exe" : "curl");

/** One `key = "value"` line of a curl config file. */
export function configLine(key: string, value: string): string {
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(value)) throw new RangeError(`${key} contains a control character`);
  return `${key} = "${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"\n`;
}

export interface LinkRequestOptions {
  url: string;
  userAgent: string;
  platform: NodeJS.Platform;
  /** For example `--resolve host:port:ip` to pin the address a caller has checked. */
  extraArgs?: readonly string[];
}

export function buildLinkRequest(o: LinkRequestOptions): CurlRequest {
  return {
    command: curlCommand(o.platform),
    args: [
      "-q",
      "--silent",
      "--show-error",
      ...(o.extraArgs ?? []),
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
      String(LINK_MAX_TIME_S),
      "--user-agent",
      o.userAgent,
      "--output",
      "-",
      "--write-out",
      WRITE_OUT,
    ],
    stdin: configLine("url", o.url),
    timeoutMs: LINK_MAX_TIME_S * 1000 + KILL_GRACE_MS,
  };
}

export interface IpReadRequestOptions {
  socks5Url: string;
  serviceUrl: string;
  userAgent: string;
  platform: NodeJS.Platform;
}

export function buildIpReadRequest(o: IpReadRequestOptions): CurlRequest {
  return {
    command: curlCommand(o.platform),
    args: [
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
      String(READ_MAX_TIME_S),
      "--max-time",
      String(READ_MAX_TIME_S),
      "--user-agent",
      o.userAgent,
      "--output",
      "-",
      "--write-out",
      WRITE_OUT,
    ],
    stdin: configLine("proxy", o.socks5Url) + configLine("url", o.serviceUrl),
    timeoutMs: READ_MAX_TIME_S * 1000 + KILL_GRACE_MS,
  };
}

/** Splits curl's stdout into the body and our `--write-out` line. */
export function parseWriteOut(stdout: string): { body: string; status: number; remoteIp: string } | null {
  const cut = stdout.lastIndexOf("\n");
  if (cut < 0) return null;
  const match = /^(\d{3}) ?(\S*)$/.exec(stdout.slice(cut + 1));
  if (match === null) return null;
  return { body: stdout.slice(0, cut), status: Number(match[1]), remoteIp: match[2] ?? "" };
}

export interface RunCurlOptions {
  /** The environment of curl; by default the caller's. */
  env?: NodeJS.ProcessEnv;
}

/** Runs curl; rejects only on abort. A curl that cannot start is exit code null. */
export function runCurl(req: CurlRequest, signal: AbortSignal, o: RunCurlOptions = {}): Promise<CurlResult> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason as Error);
      return;
    }
    const child = spawn(req.command, req.args, {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      ...(o.env === undefined ? {} : { env: o.env }),
    });
    let head = "";
    let tail = "";
    let total = 0;
    let stderr = "";
    let settled = false;
    let timedOut = false;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      fn();
    };
    const onAbort = () => {
      child.kill("SIGKILL");
      finish(() => { reject(signal.reason as Error); });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, req.timeoutMs);
    signal.addEventListener("abort", onAbort, { once: true });

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      total += chunk.length;
      if (head.length < STDOUT_HEAD_BYTES) head += chunk.slice(0, STDOUT_HEAD_BYTES - head.length);
      tail = (tail + chunk).slice(-STDOUT_TAIL_BYTES);
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      if (stderr.length < 4096) stderr += chunk;
    });
    child.stdin.on("error", () => { /* curl exited before reading its config; its exit code says why */ });
    child.stdin.end(req.stdin);

    child.on("error", (error) => {
      finish(() => { resolve({ exitCode: null, timedOut: false, stdout: "", stderr: error.message }); });
    });
    child.on("close", (code) => {
      const stdout = total <= STDOUT_HEAD_BYTES ? head : head + tail.slice(tail.lastIndexOf("\n"));
      finish(() => { resolve({ exitCode: code, timedOut, stdout, stderr }); });
    });
  });
}
