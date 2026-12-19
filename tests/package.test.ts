import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as api from "../src/index.js";

describe("public API", () => {
  it("exports runTest, summarize, the node io, the rotation counts and the version", () => {
    expect(Object.keys(api).sort()).toEqual(["IP_SERVICES", "ROTATION_COUNTS", "VERSION", "createNodeIo", "runTest", "summarize"]);
    expect(api.ROTATION_COUNTS).toEqual([10, 50, 100, 500, "infinite"]);
  });

  it("VERSION is the package version", () => {
    const pkg = JSON.parse(readFileSync(join(__dirname, "..", "package.json"), "utf8")) as { version: string };
    expect(api.VERSION).toBe(pkg.version);
  });
});
