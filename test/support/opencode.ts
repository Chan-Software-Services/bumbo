// The OpenCode adapter as a test runs it: the pinned binary, the scripted model, and a home and XDG
// directories of its own, so that no test reads or writes the running user's OpenCode files.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inject, vi } from "vitest";
import { type OpencodePaths, opencodeHarness } from "../../src/harness/opencode/opencode.ts";
import { openHome } from "../../src/home/home.ts";
import type { Settings } from "../../src/home/settings.ts";
import type { ScriptedTurn } from "../contract/harness.ts";
import { emptyDir, freshHome } from "./home.ts";
import { scriptedModel } from "./scripted-model.ts";

/** What OpenCode puts before the name of each tool of the `bumbo` server. */
const PREFIX = "bumbo_";

export async function scriptedOpencode() {
  const root = emptyDir();
  for (const name of Object.keys(process.env)) {
    if (name.startsWith("OPENCODE_")) vi.stubEnv(name, undefined);
  }
  vi.stubEnv("HOME", root);
  for (const kind of ["CONFIG", "DATA", "STATE", "CACHE"]) {
    vi.stubEnv(`XDG_${kind}_HOME`, join(root, kind.toLowerCase()));
  }
  // The catalogue of real models: no test needs it, and fetching it takes seconds of every turn.
  vi.stubEnv("OPENCODE_DISABLE_MODELS_FETCH", "1");

  const model = await scriptedModel();
  // Where the install puts the settings OpenCode takes only from its global configuration.
  mkdirSync(join(root, "config", "opencode"), { recursive: true });
  writeFileSync(
    join(root, "config", "opencode", "opencode.jsonc"),
    JSON.stringify({
      update: "disable",
      providers: {
        scripted: {
          package: "@opencode/ai/providers/openai-compatible",
          settings: { baseURL: model.url, apiKey: "made-up" },
          models: { model: {} },
        },
      },
    }),
  );

  const paths: OpencodePaths = {
    binary: inject("opencode"),
    claude: join(root, "no-claude"),
    turns: join(root, "turns"),
    databases: join(root, "databases"),
  };
  const settingsInput = { model: { opencode: "scripted/model" } };
  const settings: Settings = openHome(freshHome(settingsInput)).settings;

  return {
    paths,
    model,
    settings,
    harness: opencodeHarness(paths)(settings),
    /** Has the model take turns as the harness contract writes them. */
    script(...turns: ScriptedTurn[]): void {
      for (const { calls, reply } of turns) {
        if (calls) {
          model.script({ calls: calls.map(({ tool, args }) => ({ tool: PREFIX + tool, args })) });
        }
        model.script({ reply });
      }
    },
    /** The tools the model was last offered, by the names the tool server gives them. */
    offered(): string[] {
      const tools = model.requests.at(-1)?.tools ?? [];
      return tools.map((tool) => (tool.startsWith(PREFIX) ? tool.slice(PREFIX.length) : tool));
    },
    async close(): Promise<void> {
      await model.close();
      vi.unstubAllEnvs();
    },
  };
}
