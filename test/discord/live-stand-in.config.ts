import { defineConfig } from "vitest/config";

// What live-gate.test.ts starts Vitest with: the stand-in run alone, which the project's own
// configuration does not find.
export default defineConfig({
  test: {
    include: ["test/discord/live-stand-in.ts"],
    testTimeout: 30_000,
  },
});
