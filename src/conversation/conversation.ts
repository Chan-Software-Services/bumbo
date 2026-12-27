// Talk about the to-do: a thread for each conversation, its stored turns and a model turn for each
// message of Daniel's. A message is stored as it arrives, and its job outlasts a stop of the engine.
import { readFileSync } from "node:fs";
import type { Door, DoorEvent } from "../door/port.ts";
import type { Log } from "../engine/activity.ts";
import type { Board } from "../engine/board.ts";
import type { Clock } from "../engine/clock.ts";
import type { JobQueue, Keep } from "../engine/jobs.ts";
import { RESUMABLE } from "../engine/prune.ts";
import { queue } from "../engine/queue.ts";
import { isUnsafe, lastSelfCheck } from "../engine/selfcheck.ts";
import { type Answer, HarnessError, type HarnessFactory } from "../harness/port.ts";
import type { Home } from "../home/home.ts";
import type { Store } from "../store/store.ts";
import { type Origin, turnOrigin, turnRole } from "../store/values.ts";
import type { Todo } from "../todo/todo.ts";
import type { ToolServer } from "../tools/server.ts";
import { bumboTools } from "../tools/tools.ts";

const INSTRUCTIONS = readFileSync(new URL("./instructions.md", import.meta.url), "utf8");

const KIND = "conversation";
// Ahead of the engine's own jobs.
const PRIORITY = 0;
/** How long before the typing indicator ends it is shown again, in milliseconds. */
const TYPING_AHEAD = 2000;
const NAME_LENGTH = 40;

type Said = Extract<DoorEvent, { kind: "message" }>;

/** One stored turn: what Daniel said, what Bumbo answered, or the receipt under an answer. */
interface Turn {
  role: ReturnType<typeof turnRole>;
  origin: Origin;
  text: string;
}

/**
 * A conversation job: the thread, and the stored turn of the message it answers. As its turn goes
 * on it keeps what a start after a crash has to say for it.
 */
interface Ask {
  threadId: string;
  turn: number;
  /** What the turn has changed so far, in the receipt's words. */
  changes?: string[];
  /** The stored turn of the answer, once there is one. */
  answer?: number;
}

export interface ConversationDeps {
  store: Store;
  home: Home;
  door: Door;
  clock: Clock;
  log: Log;
  todo: Todo;
  board: Board;
  jobs: JobQueue;
  tools: ToolServer;
  harnessFactory: HarnessFactory;
}

/** The first message of a session that has none of what was said before. */
function replayed(history: Turn[], said: string): string {
  if (history.length === 0) return said;
  return [
    "The conversation so far, one turn on each line with its role and origin:",
    // As JSON, so that no text can pass itself off as another turn.
    ...history.map(({ role, origin, text }) => JSON.stringify({ role, origin, text })),
    "",
    "Daniel's message now:",
    said,
  ].join("\n");
}

/** Why there is no answer, in code's words. */
const cannotThink = (why: string) =>
  `I can't think right now (${why}). Your list still works with the buttons and /todo.`;

/** The receipt of a turn's changes, and nothing for a turn that made none. */
const receiptOf = (changes: string[]) =>
  changes.length > 0 ? `Changes: ${changes.join("; ")}` : "";

/** An answer as its thread is told it, the receipt under the words. */
const posted = (words: string, receipt: string) => [words, receipt].filter(Boolean).join("\n\n");

export function conversation(deps: ConversationDeps) {
  const { store, home, door, clock, log, todo, board, jobs, tools, harnessFactory } = deps;
  const { db } = store;
  // So that two messages reach the job queue in the order they came.
  const inOrder = queue();

  const rowOf = (threadId: string) =>
    db
      .prepare(
        "SELECT id, harness, harness_session, tainted, last_at FROM conversations WHERE thread_id = ?",
      )
      .get(threadId);

  /** The thread a message is to be answered in, if it is talk to Bumbo at all. */
  async function threadOf({ ref, text, topLevel }: Said): Promise<string | undefined> {
    if (topLevel) {
      const name = [...text.replace(/\s+/g, " ")].slice(0, NAME_LENGTH).join("");
      return door.startThread(ref, name);
    }
    const known =
      rowOf(ref.channelId) ??
      db.prepare("SELECT 1 FROM day_posts WHERE thread_id = ?").get(ref.channelId);
    return known ? ref.channelId : undefined;
  }

  function open(threadId: string): void {
    const at = clock.now().toISOString();
    db.prepare(
      "INSERT INTO conversations (thread_id, harness, tainted, created_at, last_at) VALUES (?, ?, 0, ?, ?) ON CONFLICT (thread_id) DO NOTHING",
    ).run(threadId, home.settings.harness, at, at);
  }

  /** What was said before the message of turn `ask`, and what was answered since it came. */
  function historyOf(id: number, ask: number): Turn[] {
    return db
      .prepare(
        "SELECT role, origin, text FROM turns WHERE conversation_id = ? AND (id < ? OR role != 'daniel') ORDER BY id",
      )
      .all(id, ask)
      .map((row) => ({
        role: turnRole(row.role),
        origin: turnOrigin(row.origin),
        text: String(row.text),
      }));
  }

  /** Stores an answer and its receipt, with what else is to be stored with them or not at all. */
  function recordAnswer(id: number, answer: Turn, receipt: string, also: (turn: number) => void) {
    db.exec("BEGIN");
    try {
      const turn = record(id, answer);
      if (receipt) record(id, { role: "tool", origin: answer.origin, text: receipt });
      also(turn);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  /** Stores a turn and says which it is. */
  function record(id: number, { role, origin, text }: Turn): number {
    const { lastInsertRowid } = db
      .prepare("INSERT INTO turns (conversation_id, at, role, origin, text) VALUES (?, ?, ?, ?, ?)")
      .run(id, clock.now().toISOString(), role, origin, text);
    return Number(lastInsertRowid);
  }

  const markTainted = (id: number): void => {
    db.prepare("UPDATE conversations SET tainted = 1 WHERE id = ?").run(id);
  };

  function instructions(): string {
    let soul = "";
    try {
      soul = home.read("SOUL.md");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    return [INSTRUCTIONS, soul].filter(Boolean).join("\n");
  }

  /** Shows that an answer is coming until the function returned is called. */
  function typing(threadId: string): () => void {
    let stopped = false;
    let cancel: (() => void) | undefined;
    const show = async () => {
      if (stopped) return;
      // An indicator that does not show holds nothing up.
      await door.typing(threadId).catch(() => {});
      if (!stopped) cancel = clock.after(door.traits.typingLasts - TYPING_AHEAD, show);
    };
    void show();
    return () => {
      stopped = true;
      cancel?.();
    };
  }

  /** Posts an answer, and says so in `#activity` if the thread would not take it. */
  async function send(threadId: string, text: string, tainted: boolean): Promise<void> {
    try {
      await door.reply(threadId, tainted ? { text, untrusted: true } : { text });
    } catch (error) {
      await log("reply-failed", "An answer could not be posted in its thread.");
      throw error;
    }
  }

  async function answer(job: Ask, keep: Keep, answered: () => void): Promise<void> {
    const { threadId, turn: ask } = job;
    const row = rowOf(threadId);
    const id = Number(row?.id);
    const history = historyOf(id, ask);
    const said = String(db.prepare("SELECT text FROM turns WHERE id = ?").get(ask)?.text);

    let tainted = row?.tainted !== 0 || history.some(({ origin }) => origin === "outside");
    if (tainted) markTainted(id);
    const changes: string[] = [];
    const settings = home.settings;
    const turn = tools.open({
      tools: bumboTools({
        home,
        todo,
        board,
        changed: (words) => {
          changes.push(...words);
          // Kept as it is made: a crash from here on must still say it.
          keep({ ...job, changes });
        },
        lastSelfCheck: () => lastSelfCheck(store),
      }),
      taint: () => {
        tainted = true;
        markTainted(id);
      },
    });

    let reply: Answer | undefined;
    let failure: string | undefined;
    const think = async (): Promise<Answer> => {
      const harness = harnessFactory(settings);
      const recent = clock.now().getTime() - Date.parse(String(row?.last_at)) < RESUMABLE;
      const last = recent && row?.harness === settings.harness ? row.harness_session : undefined;
      const resume = typeof last === "string" ? last : undefined;
      const from = (session: string | undefined) =>
        harness.continueConversation({
          conversationId: threadId,
          resume: session,
          instructions: instructions(),
          message: session === undefined ? replayed(history, said) : said,
          tools: turn.access,
          timeoutMs: settings.turnTimeoutSeconds * 1000,
        });
      const answer = await from(resume).catch((error: unknown) => {
        const gone = error instanceof HarnessError && error.kind === "expired";
        if (!gone || resume === undefined) throw error;
        return from(undefined);
      });
      if (!answer.text.trim()) throw new HarnessError("bad-output", "The reply was empty.");
      return answer;
    };
    try {
      // An unsafe harness is given no turn: its self-check found that it does not keep to one.
      if (isUnsafe(store, settings.harness)) failure = "unsafe harness";
      else reply = await think();
    } catch (error) {
      const kind = error instanceof HarnessError ? error.kind : "unavailable";
      // A session the harness has lost even when it was given none is one that cannot be had.
      failure = kind === "expired" ? "unavailable" : kind.replace("-", " ");
      console.error(`A turn failed: ${(error as Error).message}`);
    } finally {
      turn.end();
    }

    const words = reply?.text ?? cannotThink(failure ?? "unavailable");
    const receipt = receiptOf(changes);
    // A tainted session chose what the receipt names, so it is no more to be trusted than the reply.
    const origin = tainted ? "outside" : "code";
    recordAnswer(id, { role: "bumbo", origin, text: words }, receipt, (turn) => {
      keep({ ...job, changes, answer: turn });
      // A turn that failed leaves no session: it may hold half of the turn, or none of it, and the
      // next one is told everything by replay.
      db.prepare(
        "UPDATE conversations SET harness = ?, harness_session = ?, last_at = ? WHERE id = ?",
      ).run(settings.harness, reply?.resume ?? null, clock.now().toISOString(), id);
    });

    answered();
    // Said before the reply, which may fail too.
    if (failure !== undefined) await log("turn-failed", `A turn failed: ${failure}.`);
    await send(threadId, posted(words, receipt), tainted);
  }

  /**
   * Answers for a turn that a crash cut off, with the model asked nothing again, as the turn may
   * have changed the list. An answer that was stored is posted, as the thread may not have it: a
   * crash after the post and before the job's end has it twice. Else Daniel gets the apology, with
   * the receipt of what the turn had changed.
   */
  async function pickUp({ threadId, changes = [], answer }: Ask): Promise<void> {
    const row = rowOf(threadId);
    const id = Number(row?.id);
    const tainted = row?.tainted !== 0;
    const receipt = receiptOf(changes);
    const stored = db
      .prepare("SELECT text FROM turns WHERE id = ? AND conversation_id = ?")
      .get(answer ?? null, id);
    if (stored) return send(threadId, posted(String(stored.text), receipt), tainted);

    const text = cannotThink("unavailable");
    recordAnswer(id, { role: "bumbo", origin: tainted ? "outside" : "code", text }, receipt, () => {
      db.prepare("UPDATE conversations SET harness_session = NULL WHERE id = ?").run(id);
    });
    await log("turn-failed", "A turn failed: the engine stopped in the middle of it.");
    await send(threadId, posted(text, receipt), tainted);
  }

  /** Queues the answer to a stored message, and ends when it is posted or left for the next start. */
  function enqueue(ask: Ask): Promise<void> {
    const answered = typing(ask.threadId);
    const job = { kind: KIND, priority: PRIORITY, key: ask.threadId, payload: ask };
    return jobs.add(job, (keep) => answer(ask, keep, answered)).finally(answered);
  }

  return {
    /** Answers, or queues, what the engine left unanswered when it last stopped. */
    resume(): Promise<unknown> {
      // Taken and queued before anything new can be.
      const answers = jobs.takeLeft(KIND).map(({ payload, begun }) => {
        const ask = payload as Ask;
        return begun ? pickUp(ask) : enqueue(ask);
      });
      return Promise.allSettled(answers).then((ends) => {
        for (const end of ends) {
          if (end.status === "rejected") {
            console.error(`Could not answer a message: ${(end.reason as Error).message}`);
          }
        }
      });
    },

    async message(message: Said): Promise<void> {
      const said = message.text.trim();
      if (!said) return;
      // In a box, so that the order waits for the message to be queued and not for its answer.
      const queued = await inOrder(async () => {
        const threadId = await threadOf(message).catch(async (error: unknown) => {
          await log("thread-failed", "A message got no answer: its thread could not be opened.");
          throw error;
        });
        if (threadId === undefined) return undefined;
        open(threadId);
        const id = Number(rowOf(threadId)?.id);
        const turn = record(id, { role: "daniel", origin: "daniel", text: said });
        return { done: enqueue({ threadId, turn }) };
      });
      await queued?.done;
    },
  };
}
