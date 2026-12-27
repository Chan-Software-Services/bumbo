import { describe, expect, it } from "vitest";
import { thisHost } from "../../src/host/this-host.ts";

describe("this host", () => {
  it("is the Linux adapter's on Linux x64", () => {
    expect(thisHost("linux", "x64").nodeBuild).toBe("linux-x64");
  });

  it.each([
    ["arm64", "darwin-arm64", "opencode-darwin-arm64.zip"],
    ["x64", "darwin-x64", "opencode-darwin-x64-baseline.zip"],
  ] as const)("is the macOS adapter's on macOS %s", (arch, nodeBuild, opencodeArchive) => {
    expect(thisHost("darwin", arch)).toMatchObject({ nodeBuild, opencodeArchive });
  });

  it.each([
    ["win32", "x64"],
    ["linux", "arm64"],
    ["darwin", "ia32"],
  ] as const)("is none that Bumbo runs on when it is %s %s", (platform, arch) => {
    expect(() => thisHost(platform, arch)).toThrow(
      new Error(`Bumbo runs on Linux x64 and on macOS, not on ${platform} ${arch}.`),
    );
  });
});
