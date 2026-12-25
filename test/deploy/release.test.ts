import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const WORKFLOW = readFileSync(
  new URL("../../.github/workflows/release.yml", import.meta.url),
  "utf8",
);

/** The lines of the block under the top-level `key`, as the file has them. */
function block(key: string): string[] {
  const lines = WORKFLOW.split("\n");
  const from = lines.indexOf(`${key}:`);
  const length = lines.slice(from + 1).findIndex((line) => /^\S/.test(line));
  return lines.slice(from + 1, length < 0 ? undefined : from + 1 + length).filter(Boolean);
}

describe("the release workflow", () => {
  it("runs for a pushed v* tag and for nothing else", () => {
    expect(block("on")).toEqual(["  push:", "    tags:", '      - "v*"']);
  });

  it("creates the release of the tag that was pushed, with generated notes", () => {
    const commands = WORKFLOW.split("\n").filter((line) => line.includes("gh release"));

    expect(commands).toEqual([
      '        run: gh release create "$TAG" --repo "$GITHUB_REPOSITORY" --verify-tag --generate-notes',
    ]);
    expect(WORKFLOW).toMatch(/^ +TAG: \$\{\{ github\.ref_name \}\}$/m);
  });

  it("may write the repository's contents in its one job only", () => {
    expect(block("permissions")).toEqual(["  contents: read"]);
    expect(WORKFLOW.match(/^ +contents: write$/gm)).toHaveLength(1);
  });
});
