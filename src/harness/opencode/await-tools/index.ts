// The OpenCode plugin of every turn: it holds the turn's message back until OpenCode has the tools
// of Bumbo's tool server. OpenCode itself waits two seconds for them, which no setting changes, and
// then asks the model without them. It loads this directory by its path, so this file imports
// nothing of Bumbo's.
import { writeFile } from "node:fs/promises";

export interface AwaitToolsOptions {
  /** The tool server's name in OpenCode's configuration. */
  server: string;
  /** How long the message is held back at most. */
  limitMs: number;
  /** The file that gets the reason when the tools did not come. OpenCode reports none. */
  failure: string;
}

/** The part of OpenCode's plugin API used here. */
interface PluginContext {
  options: AwaitToolsOptions;
  mcp: {
    list(): Promise<{ data: { name: string; status: { status: string; error?: string } }[] }>;
  };
  session: { hook(name: "prompt", run: () => Promise<void>): Promise<unknown> };
}

const POLL_MS = 50;

export default {
  id: "bumbo-await-tools",
  setup: async ({ options, mcp, session }: PluginContext): Promise<void> => {
    /** Why the tools did not come, or undefined once they are there. */
    async function missing(): Promise<string | undefined> {
      const deadline = Date.now() + options.limitMs;
      while (Date.now() < deadline) {
        const { data } = await mcp.list();
        const status = data.find(({ name }) => name === options.server)?.status;
        if (status?.status === "connected") return undefined;
        // OpenCode tries no failed server again before the model's first request.
        if (status !== undefined && status.status !== "pending") {
          return `Bumbo's tools did not come: ${status.error ?? status.status}`;
        }
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      }
      return `Bumbo's tools did not come within ${options.limitMs / 1000} s`;
    }

    // It runs before OpenCode takes the message in, so a throw here ends the run with the model
    // never asked.
    await session.hook("prompt", async () => {
      const reason = await missing();
      if (reason === undefined) return;
      await writeFile(options.failure, reason, { mode: 0o600 });
      throw new Error(reason);
    });
  },
};
