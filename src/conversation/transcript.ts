// The stored conversations: a row for each thread, and its turns.
import type { Clock } from "../engine/clock.ts";
import type { Home } from "../home/home.ts";
import type { Store } from "../store/store.ts";
import { type Origin, turnOrigin, turnRole } from "../store/values.ts";

/** One stored turn: what Daniel said, what Bumbo answered, or the receipt under an answer. */
export interface Turn {
  role: ReturnType<typeof turnRole>;
  origin: Origin;
  text: string;
}

/** The receipt of a turn's changes, and nothing for a turn that made none. */
export const receiptOf = (changes: string[]) =>
  changes.length > 0 ? `Changes: ${changes.join("; ")}` : "";

export type Transcript = ReturnType<typeof transcript>;

export function transcript({ store, home, clock }: { store: Store; home: Home; clock: Clock }) {
  const { db } = store;

  const rowOf = (threadId: string) =>
    db
      .prepare(
        "SELECT id, harness, harness_session, tainted, last_at FROM conversations WHERE thread_id = ?",
      )
      .get(threadId);

  /** Stores a turn and says which it is. */
  function record(id: number, { role, origin, text }: Turn): number {
    const { lastInsertRowid } = db
      .prepare("INSERT INTO turns (conversation_id, at, role, origin, text) VALUES (?, ?, ?, ?, ?)")
      .run(id, clock.now().toISOString(), role, origin, text);
    return Number(lastInsertRowid);
  }

  /** Stores an answer with its receipt, and says which turn it is. */
  function recordAnswer(id: number, answer: Omit<Turn, "role">, changes: string[]): number {
    const turn = record(id, { ...answer, role: "bumbo" });
    const receipt = receiptOf(changes);
    if (receipt) record(id, { role: "tool", origin: answer.origin, text: receipt });
    return turn;
  }

  /** Has the next turn told everything by replay, as the session does not have all of it. */
  function forgetSession(id: number): void {
    db.prepare("UPDATE conversations SET harness_session = NULL WHERE id = ?").run(id);
  }

  const isTainted = (id: number): boolean =>
    db.prepare("SELECT tainted FROM conversations WHERE id = ?").get(id)?.tainted !== 0;

  return {
    rowOf,
    record,
    recordAnswer,
    forgetSession,

    /** Stores the word that a turn was cut off, with what it had changed. */
    recordCutOff(id: number, text: string, changes: string[]): number {
      const turn = recordAnswer(id, { origin: isTainted(id) ? "outside" : "code", text }, changes);
      forgetSession(id);
      return turn;
    },

    /** Whether a thread is one that Bumbo listens in. */
    knows: (threadId: string): boolean =>
      (rowOf(threadId) ??
        db.prepare("SELECT 1 FROM day_posts WHERE thread_id = ?").get(threadId)) !== undefined,

    /** Makes the conversation of a thread, unless there is one, and says which it is. */
    open(threadId: string): number {
      const at = clock.now().toISOString();
      db.prepare(
        "INSERT INTO conversations (thread_id, harness, tainted, created_at, last_at) VALUES (?, ?, 0, ?, ?) ON CONFLICT (thread_id) DO NOTHING",
      ).run(threadId, home.settings.harness, at, at);
      return Number(rowOf(threadId)?.id);
    },

    /** What was said before the message of turn `ask`, and what was answered since it came. */
    historyOf: (id: number, ask: number): Turn[] =>
      db
        .prepare(
          "SELECT role, origin, text FROM turns WHERE conversation_id = ? AND (id < ? OR role != 'daniel') ORDER BY id",
        )
        .all(id, ask)
        .map((row) => ({
          role: turnRole(row.role),
          origin: turnOrigin(row.origin),
          text: String(row.text),
        })),

    markTainted(id: number): void {
      db.prepare("UPDATE conversations SET tainted = 1 WHERE id = ?").run(id);
    },
  };
}
