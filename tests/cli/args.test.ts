import { describe, expect, it } from "vitest";
import { maskLink, maskSocks5, parseArgs, parseLink, parseRotations, parseSocks5 } from "../../src/cli/args.js";

describe("parseSocks5", () => {
  it.each([
    ["socks5://user:pass@203.0.113.9:1080", "socks5h://user:pass@203.0.113.9:1080"],
    ["socks5h://user:pass@203.0.113.9:1080", "socks5h://user:pass@203.0.113.9:1080"],
    ["user:pass@203.0.113.9:1080", "socks5h://user:pass@203.0.113.9:1080"],
    ["203.0.113.9:1080", "socks5h://203.0.113.9:1080"],
    ["socks5://proxy.example.com:1080", "socks5h://proxy.example.com:1080"],
    ["  user:pass@203.0.113.9:1080 ", "socks5h://user:pass@203.0.113.9:1080"],
  ])("accepts %j", (input, url) => {
    expect(parseSocks5(input)).toEqual({ ok: true, value: url });
  });

  it.each(["", "http://203.0.113.9:1080", "socks5://203.0.113.9", "socks5://203.0.113.9:0", "socks5://203.0.113.9:70000", "not a url"])(
    "rejects %j",
    (input) => {
      expect(parseSocks5(input)).toEqual({ ok: false, error: "SOCKS5 must look like login:password@host:port." });
    },
  );
});

describe("parseLink", () => {
  it.each(["https://example.com/api/ip/abc", "http://example.com:8080/change?key=1"])("accepts %j", (input) => {
    expect(parseLink(input)).toEqual({ ok: true, value: input });
  });

  it.each(["", "ftp://example.com/x", "example.com/x", "https://"])("rejects %j", (input) => {
    expect(parseLink(input)).toEqual({ ok: false, error: "The IP change link must be an http or https URL." });
  });
});

describe("parseRotations", () => {
  it.each([
    ["10", 10],
    ["50", 50],
    ["100", 100],
    ["500", 500],
    ["no-limit", "infinite"],
  ] as const)("accepts %j", (input, value) => {
    expect(parseRotations(input)).toEqual({ ok: true, value });
  });

  it.each(["", "1", "20", "1000", "infinite", "ten"])("rejects %j", (input) => {
    expect(parseRotations(input)).toEqual({ ok: false, error: "Rotations must be 10, 50, 100, 500 or no-limit." });
  });
});

describe("parseArgs", () => {
  it("reads the three fields", () => {
    expect(
      parseArgs(["--socks5", "user:pass@203.0.113.9:1080", "--link", "https://example.com/x", "--rotations", "50"]),
    ).toEqual({ ok: true, value: { socks5: "user:pass@203.0.113.9:1080", link: "https://example.com/x", rotations: "50" } });
  });

  it("missing fields are left out (they are asked for)", () => {
    expect(parseArgs([])).toEqual({ ok: true, value: {} });
  });

  it("--help", () => {
    expect(parseArgs(["--help"])).toEqual({ ok: true, value: { help: true } });
  });

  it.each([[["--socks5"]], [["--bogus", "1"]], [["extra"]]])("rejects %j", (argv) => {
    expect(parseArgs(argv)).toMatchObject({ ok: false });
  });
});

describe("masking", () => {
  it("hides the SOCKS5 password", () => {
    expect(maskSocks5("socks5h://user:secret@203.0.113.9:1080")).toBe("socks5h://user:***@203.0.113.9:1080");
    expect(maskSocks5("socks5h://203.0.113.9:1080")).toBe("socks5h://203.0.113.9:1080");
  });

  it("hides long path parts of the link except their last three characters, and the whole query", () => {
    expect(maskLink("https://example.com/api/ip/AbCdEfGhIjKlMnOpQrStUvWxRzg")).toBe("https://example.com/api/ip/…Rzg");
    expect(maskLink("https://example.com/change?key=abcdef&x=1")).toBe("https://example.com/change?…");
    expect(maskLink("https://user:pw@example.com/a")).toBe("https://example.com/a");
  });
});
