// What waits for a model session: so many run at once, and one at a time for each key.
import type { Store } from "../store/store.ts";
import type { Clock } from "./clock.ts";

export interface Job {
  kind: string;
  /** Lower goes first, and the earlier of two that are alike. */
  priority: number;
  /** No two jobs of one key run at once, and they run in the order they came. */
  key: string;
  payload: unknown;
}

interface Waiting {
  job: Job;
  start(): Promise<void>;
}

/** `atOnce` is how many may run at a time, asked each time one could start. */
export function jobQueue(store: Store, clock: Clock, atOnce: () => number) {
  const { db } = store;
  const now = () => clock.now().toISOString();
  const started = db.prepare("UPDATE jobs SET state = 'running', started_at = ? WHERE id = ?");
  const ended = db.prepare("UPDATE jobs SET state = ?, finished_at = ?, error = ? WHERE id = ?");
  // The order of arrival.
  const waiting: Waiting[] = [];
  const running = new Set<string>();

  // What the last run of the engine left undone has nobody waiting for it.
  db.prepare(
    "UPDATE jobs SET state = 'failed', finished_at = ?, error = ? WHERE state IN ('queued', 'running')",
  ).run(now(), "The engine stopped before this ended.");

  function startNext(): void {
    while (running.size < atOnce()) {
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

  return {
    /** Runs `work` when its turn comes, and ends as it ends. */
    add(job: Job, work: () => Promise<void>): Promise<void> {
      const { lastInsertRowid: id } = db
        .prepare(
          "INSERT INTO jobs (kind, priority, payload, state, enqueued_at) VALUES (?, ?, ?, 'queued', ?)",
        )
        .run(job.kind, job.priority, JSON.stringify(job.payload), now());
      return new Promise((resolve, reject) => {
        const start = async () => {
          try {
            started.run(now(), id);
            await work();
            ended.run("done", now(), null, id);
            resolve();
          } catch (error) {
            ended.run("failed", now(), (error as Error).message, id);
            reject(error);
          }
        };
        waiting.push({ job, start });
        startNext();
      });
    },
  };
}

export type JobQueue = ReturnType<typeof jobQueue>;
