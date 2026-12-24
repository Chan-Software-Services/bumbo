import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    globalSetup: ["test/support/global-setup.ts"],
    // A test that lets days pass runs every sweep of them on real files, which on a busy machine
    // takes longer than the default allows.
    testTimeout: 30_000,
  },
});
