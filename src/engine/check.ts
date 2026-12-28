// What the self-check and the walk share: one job, whose turn must answer. It goes behind Daniel's
// conversations, but for a self-check that an update waits for.
import {
  type Harness,
  HarnessError,
  type HarnessFactory,
  type JobRequest,
} from "../harness/port.ts";
import type { Home } from "../home/home.ts";
import type { Settings } from "../home/settings.ts";
import type { Store } from "../store/store.ts";
import type { Todo } from "../todo/todo.ts";
import type { Tool, ToolServer } from "../tools/server.ts";
import type { Log } from "./activity.ts";
import type { Board } from "./board.ts";
import type { JobQueue } from "./jobs.ts";

// Behind Daniel's conversations.
const PRIORITY = 1;
// Ahead of them.
const AHEAD = -1;

/** What a check's turn is made of. */
export interface CheckDeps {
  store: Store;
  home: Home;
  jobs: JobQueue;
  tools: ToolServer;
  harnessFactory: HarnessFactory;
  log: Log;
  todo: Todo;
  board: Pick<Board, "refresh" | "waitingCards">;
}

/**
 * Returns the check of `kind` as one job, behind Daniel's conversations unless it is asked for
 * `ahead` of them, run with the settings as they are when it is asked for. It ends with nothing when
 * the engine stops before the check's turn in the queue comes.
 */
export function queuedCheck<Result>(
  { home, jobs }: Pick<CheckDeps, "home" | "jobs">,
  kind: string,
  run: (settings: Settings) => Promise<Result>,
): (ahead?: boolean) => Promise<Result | undefined> {
  // One the engine left when it last stopped is closed: whoever asked for it has had no answer to
  // wait on since.
  jobs.takeLeft(kind);
  return async (ahead = false) => {
    // Taken now: by the time the check's turn comes, the harness may have been switched.
    const settings = home.settings;
    let result: Result | undefined;
    const priority = ahead ? AHEAD : PRIORITY;
    await jobs.add({ kind, priority, key: kind, payload: {} }, async () => {
      result = await run(settings);
    });
    return result;
  };
}

/** What the harness answers a check's turn with, given `offered` and no other tool: it must say something. */
export async function answerOf(
  tools: ToolServer,
  offered: Tool[],
  harness: Harness,
  request: Omit<JobRequest, "tools">,
): Promise<string> {
  const turn = tools.open({ tools: offered, taint: () => {} });
  try {
    const { text } = await harness.runJob({ ...request, tools: turn.access });
    if (!text.trim()) throw new HarnessError("bad-output", "The reply was empty.");
    return text.trim();
  } finally {
    turn.end();
  }
}

/**
 * What kept the turn of `check` from answering, which the log gets in full: the kind of failure, and
 * the harness's plain words where it has any.
 */
export function failureOf(check: string, error: unknown): string {
  console.error(`The ${check}'s turn failed: ${(error as Error).message}`);
  if (!(error instanceof HarnessError)) return "unavailable";
  return error.plain ? `${error.kind}: ${error.plain}` : error.kind;
}
