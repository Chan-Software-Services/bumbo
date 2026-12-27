import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { OpencodePaths } from "../../src/harness/opencode/opencode.ts";
import type { ScriptedTurn } from "../contract/harness.ts";
import { scriptedModel } from "./scripted-model.ts";

/** What OpenCode puts before the name of each tool of the `bumbo` server. */
const PREFIX = "bumbo_";

/**
 * The real OpenCode binary on the stand-in model, with everything it keeps under `root`. It reads
 * the environment of the process that runs it, so `setEnv` points that at `root` and away from the
 * running user's own OpenCode: a test stubs it, and a plain script sets its own.
 */
export async function scriptedOpencodeIn(
  root: string,
  binary: string,
  setEnv: (name: string, value: string | undefined) => void,
) {
  for (const name of Object.keys(process.env)) {
    if (name.startsWith("OPENCODE_")) setEnv(name, undefined);
  }
  setEnv("HOME", root);
  for (const kind of ["CONFIG", "DATA", "STATE", "CACHE"]) {
    setEnv(`XDG_${kind}_HOME`, join(root, kind.toLowerCase()));
  }
  // The catalogue of real models: no run needs it, and fetching it takes seconds of every turn.
  setEnv("OPENCODE_DISABLE_MODELS_FETCH", "1");

  const model = await scriptedModel();
  // The settings OpenCode takes only from its global configuration.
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
    binary,
    claude: join(root, "no-claude"),
    turns: join(root, "turns"),
    databases: join(root, "databases"),
    secrets: [],
  };

  return {
    paths,
    model,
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
    close: (): Promise<void> => model.close(),
  };
}
