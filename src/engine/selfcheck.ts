// The self-check: whether the harness the settings name can answer.
import { HarnessError, type HarnessFactory } from "../harness/port.ts";
import type { Home } from "../home/home.ts";
import type { Settings } from "../home/settings.ts";
import type { Store } from "../store/store.ts";
import type { ToolServer } from "../tools/server.ts";
import type { Log } from "./activity.ts";
import type { JobQueue } from "./jobs.ts";

const KIND = "self-check";
// Behind Daniel's conversations.
const PRIORITY = 1;

export interface SelfCheck {
  passed: boolean;
  /** How it went, in one line. */
  line: string;
}

export interface SelfCheckDeps {
  home: Home;
  jobs: JobQueue;
  tools: ToolServer;
  harnessFactory: HarnessFactory;
  log: Log;
}

/**
 * Returns the check: one turn on the harness the settings name when it is asked for, written to the
 * activity log. It ends with nothing when the engine stops before the check's turn in the queue comes.
 */
export function selfChecker({ home, jobs, tools, harnessFactory, log }: SelfCheckDeps) {
  // One the engine left when it last stopped is closed: whoever asked for it has had no answer to
  // wait on since.
  jobs.takeLeft(KIND);

  async function check(settings: Settings): Promise<SelfCheck> {
    const turn = tools.open({ tools: [], taint: () => {} });
    let failure: string | undefined;
    try {
      const { text } = await harnessFactory(settings).runJob({
        instructions: "This turn checks that you can answer.",
        message: "Reply with the single word OK.",
        tools: turn.access,
        timeoutMs: settings.turnTimeoutSeconds * 1000,
      });
      if (!text.trim()) failure = "bad-output";
    } catch (error) {
      failure = error instanceof HarnessError ? error.kind : "unavailable";
      console.error(`The self-check's turn failed: ${(error as Error).message}`);
    } finally {
      turn.end();
    }
    const passed = failure === undefined;
    const line = passed ? "Self-check passed." : `Self-check: the model turn failed (${failure}).`;
    await log(KIND, line, { harness: settings.harness, passed });
    return { passed, line };
  }

  return async (): Promise<SelfCheck | undefined> => {
    // Taken now: by the time the check's turn comes, the harness may have been switched again.
    const settings = home.settings;
    let result: SelfCheck | undefined;
    await jobs.add({ kind: KIND, priority: PRIORITY, key: KIND, payload: {} }, async () => {
      result = await check(settings);
    });
    return result;
  };
}

/** What `/bumbo status` and the `status` tool say of the last self-check. */
export function lastSelfCheck(store: Store): string {
  const row = store.db
    .prepare("SELECT detail FROM activity WHERE kind = ? ORDER BY id DESC LIMIT 1")
    .get(KIND);
  if (!row) return "Last self-check: none yet";
  const { harness, passed } = JSON.parse(String(row.detail));
  return `Last self-check: ${passed ? "passed" : "failed"} (${harness})`;
}
