import { expect, it, vi } from "vitest";
import { pinnedHarness } from "../../src/cli/main.ts";
import { pathsOf } from "../../src/cli/paths.ts";
import { DOOR } from "../../src/door/doors.ts";
import { claudeCodeHarness } from "../../src/harness/claude-code/claude-code.ts";
import { opencodeHarness } from "../../src/harness/opencode/opencode.ts";
import { fakeClock } from "../support/clock.ts";
import { notedGroups } from "../support/groups.ts";
import { emptyDir } from "../support/home.ts";

// Each still makes its harness: only what it is given is noted.
vi.mock("../../src/harness/claude-code/claude-code.ts", { spy: true });
vi.mock("../../src/harness/opencode/opencode.ts", { spy: true });

it("tells each pinned harness the names of the door's secrets, which it keeps from its turns", () => {
  pinnedHarness(pathsOf(emptyDir()), fakeClock("2026-12-18T00:00:00Z"), notedGroups());

  expect(DOOR.secrets).not.toEqual([]);
  for (const harness of [claudeCodeHarness, opencodeHarness]) {
    expect(vi.mocked(harness).mock.calls.map(([options]) => options.secrets)).toEqual([
      expect.arrayContaining([...DOOR.secrets]),
    ]);
  }
});
