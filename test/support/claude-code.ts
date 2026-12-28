// The Claude Code adapter as a test runs it: with the stub `claude` in place of the pinned one, and a
// home of its own for the session files, so that no test reads or writes the running user's.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { vi } from "vitest";
import {
  type ClaudeCodePaths,
  claudeCodeHarness,
} from "../../src/harness/claude-code/claude-code.ts";
import { openHome } from "../../src/home/home.ts";
import { emptyDir, freshHome } from "./home.ts";
import type { CannedTurn, Start } from "./stub-claude.ts";

const STUB = fileURLToPath(new URL("./stub-claude.ts", import.meta.url));

export function stubbedClaude() {
  const root = emptyDir();
  vi.stubEnv("HOME", root);

  const control = join(root, "stub");
  mkdirSync(control);
  const queue = join(control, "turns.json");
  writeFileSync(queue, "[]");

  const binary = join(root, "claude");
  writeFileSync(binary, `#!/bin/sh\nexec '${process.execPath}' '${STUB}' '${control}' "$@"\n`, {
    mode: 0o755,
  });
  const paths: ClaudeCodePaths = {
    binary,
    turns: join(root, "turns"),
    secrets: ["DISCORD_TOKEN"],
  };
  const { settings } = openHome(freshHome());

  return {
    paths,
    settings,
    /** Where the stub keeps its session files, as Claude Code does. */
    projects: join(root, ".claude", "projects"),
    harness: claudeCodeHarness(paths)(settings),
    /** Gives the next starts of the stub their turns: one each, in this order. */
    script(...turns: CannedTurn[]): void {
      const queued = JSON.parse(readFileSync(queue, "utf8"));
      writeFileSync(queue, JSON.stringify([...queued, ...turns]));
    },
    /** Ends once the stub, started with a held turn, is holding. */
    async held(): Promise<void> {
      await vi.waitFor(
        () => {
          if (!existsSync(join(control, "held"))) throw new Error("No held turn is holding");
        },
        { timeout: 10_000 },
      );
    },
    release(): void {
      writeFileSync(join(control, "release"), "");
    },
    /** What the stub was given each time it was started, oldest first. */
    starts(): Start[] {
      const log = join(control, "starts.jsonl");
      if (!existsSync(log)) return [];
      return readFileSync(log, "utf8")
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line) as Start);
    },
    async close(): Promise<void> {
      vi.unstubAllEnvs();
    },
  };
}
