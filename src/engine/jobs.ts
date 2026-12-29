// What waits for a model session: so many run at once, and one at a time for each key.
import type { Store } from "../store/store.ts";
import type { Clock } from "./clock.ts";

export interface Job {
  kind: string;
  /** Lower goes first, and the earlier of two that are alike. */
  priority: number;
  /** No two jobs of one key run at once, and those of one priority run in the order they came. */
  key: string;
  payload: unknown;
}

interface Waiting {
  job: Job;
  start(): Promise<void>;
  /** Ends the wait of whoever added the job, which stays queued in the store. */
  leave(): void;
}

/** Replaces a job's payload in the store, with how far it has come. */
export type Keep = (payload: unknown) => void;

/** A job that is in the store and does not run yet. */
export interface Queued {
  id: number;
  job: Job;
}

/** A job the engine had not ended when it last stopped. */
export interface LeftJob {
  /** As the job last kept it. */
  payload: unknown;
  /** It had started, so it may have done some of its work. */
  begun: boolean;
}

/** `atOnce` is how many may run at a time, asked each time one could start. */
export function jobQueue(store: Store, clock: Clock, atOnce: () => number) {
  const { db } = store;
  const now = () => clock.now().toISOString();
  const started = db.prepare("UPDATE jobs SET state = 'running', started_at = ? WHERE id = ?");
  const ended = db.prepare("UPDATE jobs SET state = ?, finished_at = ?, error = ? WHERE id = ?");
  const kept = db.prepare("UPDATE jobs SET payload = ? WHERE id = ?");
  // The order of arrival.
  const waiting: Waiting[] = [];
  const running = new Set<string>();

  // Read before this start adds any of its own.
  const left = db
    .prepare(
      "SELECT id, kind, payload, state FROM jobs WHERE state IN ('queued', 'running') ORDER BY id",
    )
    .all();
  let stopped = false;

  function startNext(): void {
    while (!stopped && running.size < atOnce()) {
      // The sort is stable, so of one priority the first to come is the first.
      const next = waiting
        .toSorted((one, other) => one.job.priority - other.job.priority)
        .find(({ job }) => !running.has(job.key));
      if (!next) return;
      waiting.splice(waiting.indexOf(next), 1);
      running.add(next.job.key);
      void next.start().finally(() => {
        running.delete(next.job.key);
        startNext();
      });
    }
  }

  /** Stores a job, for `run` to run. Safe inside a transaction, which is what it is apart for. */
  function put(job: Job): Queued {
    const { lastInsertRowid } = db
      .prepare(
        "INSERT INTO jobs (kind, priority, payload, state, enqueued_at) VALUES (?, ?, ?, 'queued', ?)",
      )
      .run(job.kind, job.priority, JSON.stringify(job.payload), now());
    return { id: Number(lastInsertRowid), job };
  }

  /**
   * Runs `work` when the turn of its job comes, and ends as it ends. What `work` keeps is the payload
   * a start after a crash is given.
   */
  function run({ id, job }: Queued, work: (keep: Keep) => Promise<void>): Promise<void> {
    // After a stop the job is left in the store for the next start.
    if (stopped) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const start = async () => {
        try {
          started.run(now(), id);
          await work((payload) => kept.run(JSON.stringify(payload), id));
          ended.run("done", now(), null, id);
          resolve();
        } catch (error) {
          ended.run("failed", now(), (error as Error).message, id);
          reject(error);
        }
      };
      waiting.push({ job, start, leave: resolve });
      startNext();
    });
  }

  return {
    put,
    run,

    /** Stores a job and runs it. */
    add: (job: Job, work: (keep: Keep) => Promise<void>): Promise<void> => run(put(job), work),

    /** The payloads of the jobs of `kind` that `takeLeft` would give. */
    left: (kind: string): unknown[] =>
      left.filter((row) => row.kind === kind).map((row) => JSON.parse(String(row.payload))),

    /**
     * The jobs of `kind` that the engine left undone when it last stopped, in the order they came.
     * Each is given once, and is the caller's to do from here on: its row is closed as failed.
     */
    takeLeft(kind: string): LeftJob[] {
      return left
        .filter((row) => row.kind === kind)
        .map((row) => {
          left.splice(left.indexOf(row), 1);
          ended.run("failed", now(), "The engine stopped before this ended.", Number(row.id));
          return { payload: JSON.parse(String(row.payload)), begun: row.state === "running" };
        });
    },

    /** Starts no more jobs. Those that run are left to end. */
    stop(): void {
      stopped = true;
      for (const { leave } of waiting.splice(0)) leave();
    },
  };
}

export type JobQueue = ReturnType<typeof jobQueue>;
