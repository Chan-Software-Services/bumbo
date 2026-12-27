import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { sumKey } from "../../src/host/pins.ts";

describe("the pins", () => {
  it("name the sum of each build", () => {
    expect(sumKey("linux-x64")).toBe("sha256");
    expect(sumKey("darwin-arm64")).toBe("sha256-darwin-arm64");
  });

  it.each(["node", "opencode"])("hold a sum of %s for each kind of host, each its own", (of) => {
    const file = new URL("../../deploy/pins.json", import.meta.url);
    const pinned = JSON.parse(readFileSync(file, "utf8"))[of];

    const sums = ["linux-x64", "darwin-arm64", "darwin-x64"].map((build) => pinned[sumKey(build)]);

    for (const sum of sums) expect(sum).toMatch(/^[0-9a-f]{64}$/);
    expect(new Set(sums).size).toBe(3);
  });

  it("hold the Node of Linux x64 where v0.1.0's updater reads it", () => {
    const file = new URL("../../deploy/pins.json", import.meta.url);

    const { node } = JSON.parse(readFileSync(file, "utf8"));

    // An update from v0.1.0 is made by v0.1.0, which refuses a release whose pins it cannot read.
    expect(node.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(node.sha256).toMatch(/^[0-9a-f]{64}$/);
  });
});
