#!/usr/bin/env node
import { createInterface } from "node:readline/promises";
import { runTest } from "../core/run-test.js";
import { summarize } from "../core/summary.js";
import type { Io, RotationCount, RotationRecord } from "../core/types.js";
import { createNodeIo } from "../io/node-io.js";
import { VERSION } from "../version.js";
import { USAGE, maskLink, maskSocks5, parseArgs, parseLink, parseRotations, parseSocks5, type Parsed } from "./args.js";
import { HEADER, formatResult, formatRotation, formatStart, formatStop } from "./report.js";

export interface CliArgs {
  socks5Url: string;
  linkUrl: string;
  rotations: RotationCount;
}

export interface CliDeps {
  createIo(args: CliArgs): Io;
  write(text: string): void;
  writeError(text: string): void;
  prompt(question: string): Promise<string>;
  signal: AbortSignal;
}

const EXIT_FINISHED = 0;
const EXIT_STOPPED = 1;
const EXIT_USAGE = 2;
const EXIT_INTERRUPTED = 130;

async function field<T>(given: string | undefined, question: string, parse: (s: string) => Parsed<T>, deps: CliDeps): Promise<Parsed<T>> {
  return parse(given ?? (await deps.prompt(question)));
}

/** Runs the console command; returns the exit code. */
export async function runCli(argv: readonly string[], deps: CliDeps): Promise<number> {
  const raw = parseArgs(argv);
  if (!raw.ok) {
    deps.writeError(`${raw.error}\n\n${USAGE}`);
    return EXIT_USAGE;
  }
  if (raw.value.help) {
    deps.write(USAGE);
    return EXIT_FINISHED;
  }
  const socks5 = await field(raw.value.socks5, "SOCKS5 (login:password@host:port): ", parseSocks5, deps);
  if (!socks5.ok) return usageError(socks5.error, deps);
  const link = await field(raw.value.link, "IP change link: ", parseLink, deps);
  if (!link.ok) return usageError(link.error, deps);
  const rotations = await field(raw.value.rotations, "Rotations (10, 50, 100, 500, no-limit): ", parseRotations, deps);
  if (!rotations.ok) return usageError(rotations.error, deps);

  const args: CliArgs = { socks5Url: socks5.value, linkUrl: link.value, rotations: rotations.value };
  const io = deps.createIo(args);
  deps.write(
    [
      `IP rotation benchmark ${VERSION}`,
      `SOCKS5:    ${maskSocks5(args.socks5Url)}`,
      `Link:      ${maskLink(args.linkUrl)}`,
      `Rotations: ${args.rotations === "infinite" ? "no limit" : String(args.rotations)}`,
      "",
      HEADER,
      "",
    ].join("\n"),
  );

  const startedAt = io.now();
  const records: RotationRecord[] = [];
  let startIp = "";
  try {
    for await (const event of runTest({ linkUrl: args.linkUrl, rotations: args.rotations }, io, deps.signal)) {
      switch (event.type) {
        case "start":
          startIp = event.ip;
          deps.write(`${formatStart(event)}\n`);
          break;
        case "rotation":
          records.push(event.record);
          deps.write(`${formatRotation(event.record)}\n`);
          break;
        case "stopped":
          deps.write(`\n${formatStop(event.reason, records.length, args.rotations)}\n`);
          return EXIT_STOPPED;
        case "finished":
          deps.write(`\n${formatResult(summarize(records, io.now() - startedAt, startIp))}\n`);
          return EXIT_FINISHED;
      }
    }
  } catch (error) {
    if (deps.signal.aborted) {
      deps.write("\nInterrupted.\n");
      return EXIT_INTERRUPTED;
    }
    throw error;
  }
  return EXIT_FINISHED;
}

function usageError(message: string, deps: CliDeps): number {
  deps.writeError(`${message}\n`);
  return EXIT_USAGE;
}

/** Open only for the question: a terminal readline would take Ctrl+C away from the running test. */
async function ask(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}

async function main(): Promise<void> {
  const ctrl = new AbortController();
  process.once("SIGINT", () => { ctrl.abort(new Error("SIGINT")); });
  process.exitCode = await runCli(process.argv.slice(2), {
    createIo: (a) => createNodeIo({ socks5Url: a.socks5Url, userAgent: `ip-rotation-benchmark/${VERSION}` }),
    write: (s) => process.stdout.write(s),
    writeError: (s) => process.stderr.write(s),
    prompt: ask,
    signal: ctrl.signal,
  });
}

if (typeof require !== "undefined" && require.main === module) {
  main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
    process.exitCode = 1;
  });
}
