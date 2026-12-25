import { inject, vi } from "vitest";
import { opencodeHarness } from "../../src/harness/opencode/opencode.ts";
import { openHome } from "../../src/home/home.ts";
import type { Settings } from "../../src/home/settings.ts";
import { emptyDir, freshHome } from "./home.ts";
import { scriptedOpencodeIn } from "./scripted-opencode.ts";

/** The real OpenCode binary on the stand-in model, for one test: it runs in a directory of its own. */
export async function scriptedOpencode() {
  const opencode = await scriptedOpencodeIn(
    emptyDir(),
    inject("opencode"),
    (name, value) => void vi.stubEnv(name, value),
  );
  const settingsInput = { model: { opencode: "scripted/model" } };
  const settings: Settings = openHome(freshHome(settingsInput)).settings;

  return {
    ...opencode,
    settings,
    harness: opencodeHarness(opencode.paths)(settings),
    async close(): Promise<void> {
      await opencode.close();
      vi.unstubAllEnvs();
    },
  };
}
