import { describe, expect, it } from "vitest";
import { releaseTag } from "../../src/engine/release.ts";

describe("the release the code runs from", () => {
  it("is the directory under releases/ that holds it", () => {
    expect(releaseTag("/home/bumbo/app/releases/v0.2.0/src/engine/release.ts")).toBe("v0.2.0");
  });

  it("is dev in a checkout", () => {
    expect(releaseTag("/home/x/bumbo/src/engine/release.ts")).toBe("dev");
    expect(releaseTag()).toBe("dev");
  });
});
