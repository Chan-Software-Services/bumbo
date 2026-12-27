import { describe, expect, it } from "vitest";
import { thisHost } from "../../src/host/this-host.ts";

describe("this host", () => {
  it("is the Linux adapter's on Linux x64", () => {
    expect(thisHost("linux", "x64").nodeBuild).toBe("linux-x64");
  });

  it.each([
    ["win32", "x64"],
    ["linux", "arm64"],
  ] as const)("is none that Bumbo runs on when it is %s %s", (platform, arch) => {
    expect(() => thisHost(platform, arch)).toThrow(
      new Error(`Bumbo runs on Linux x64 and on macOS, not on ${platform} ${arch}.`),
    );
  });
});
