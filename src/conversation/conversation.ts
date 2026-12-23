// Talk about the to-do: a thread for each conversation, its stored turns and a model turn for each
// message of Daniel's. A message is stored as it arrives, and its job outlasts a stop of the engine.
import { readFileSync } from "node:fs";
import type { Door, DoorEvent } from "../door/port.ts";
import type { Log } from "../engine/activity.ts";
import type { Board } from "../engine/board.ts";
import type { Clock } from "../engine/clock.ts";
import type { JobQueue } from "../engine/jobs.ts";
import { RESUMABLE } from "../engine/prune.ts";
import { queue } from "../engine/queue.ts";
import { lastSelfCheck } from "../engine/selfcheck.ts";
import { type Answer, HarnessError, type HarnessFactory } from "../harness/port.ts";
import type { Home } from "../home/home.ts";
import type { Store } from "../store/store.ts";
import { turnOrigin, turnRole } from "../store/values.ts";
import type { Todo } from "../todo/todo.ts";
import type { ToolServer } from "../tools/server.ts";
import { bumboTools } from "../tools/tools.ts";

const INSTRUCTIONS = readFileSync(new URL("./instructions.md", import.meta.url), "utf8");

const KIND = "conversation";
// Ahead of the engine's own jobs.
const PRIORITY = 0;
/** Discord shows the typing indicator for 10 seconds. */
const TYPING_EVERY = 8000;
const NAME_LENGTH = 40;

type Said = Extract<DoorEvent, { kind: "message" }>;

/** One stored turn: what Daniel said, what Bumbo answered, or the receipt under an answer. */
interface Turn {
  role: ReturnType<typeof turnRole>;
  origin: ReturnType<typeof turnOrigin>;
  text: string;
}

/** A conversation job: the thread, and the stored turn of the message it answers. */
interface Ask {
  threadId: string;
  turn: number;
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
      if (!stopped) cancel = clock.after(TYPING_EVERY, show);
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

  async function answer({ threadId, turn: ask }: Ask, answered: () => void): Promise<void> {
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
        changed: (words) => changes.push(...words),
        lastSelfCheck: () => lastSelfCheck(store),
      }),
      taint: () => {
        tainted = true;
        markTainted(id);
      },
    });

    let reply: Answer | undefined;
    let failure: string | undefined;
    try {
      const harness = harnessFactory(settings);
      const recent = clock.now().getTime() - Date.parse(String(row?.last_at)) < RESUMABLE;
      const last = recent && row?.harness === settings.harness ? row.harness_session : undefined;
      const resume = typeof last === "string" ? last : undefined;
      const think = (from: string | undefined) =>
        harness.continueConversation({
          conversationId: threadId,
          resume: from,
          instructions: instructions(),
          message: from === undefined ? replayed(history, said) : said,
          tools: turn.access,
          timeoutMs: settings.turnTimeoutSeconds * 1000,
        });
      reply = await think(resume).catch((error: unknown) => {
        const gone = error instanceof HarnessError && error.kind === "expired";
        if (!gone || resume === undefined) throw error;
        return think(undefined);
      });
      if (!reply.text.trim()) throw new HarnessError("bad-output", "The reply was empty.");
    } catch (error) {
      reply = undefined;
      const kind = error instanceof HarnessError ? error.kind : "unavailable";
      // A session the harness has lost even when it was given none is one that cannot be had.
      failure = kind === "expired" ? "unavailable" : kind.replace("-", " ");
      console.error(`A turn failed: ${(error as Error).message}`);
    } finally {
      turn.end();
    }

    const words = reply?.text ?? cannotThink(failure ?? "unavailable");
    const receipt = changes.length > 0 ? `Changes: ${changes.join("; ")}` : "";
    // A tainted session chose what the receipt names, so it is no more to be trusted than the reply.
    const origin = tainted ? "outside" : "code";
    record(id, { role: "bumbo", origin, text: words });
    if (receipt) record(id, { role: "tool", origin, text: receipt });
    // A turn that failed leaves no session: it may hold half of the turn, or none of it, and the
    // next one is told everything by replay.
    db.prepare(
      "UPDATE conversations SET harness = ?, harness_session = ?, last_at = ? WHERE id = ?",
    ).run(settings.harness, reply?.resume ?? null, clock.now().toISOString(), id);

    answered();
    // Said before the reply, which may fail too.
    if (failure !== undefined) await log("turn-failed", `A turn failed: ${failure}.`);
    await send(threadId, [words, receipt].filter(Boolean).join("\n\n"), tainted);
  }

  /** Answers for a turn that a crash cut off. It is not run again, as it may have changed the list. */
  async function apologize({ threadId }: Ask): Promise<void> {
    const row = rowOf(threadId);
    const id = Number(row?.id);
    const text = cannotThink("unavailable");
    record(id, { role: "bumbo", origin: "code", text });
    db.prepare("UPDATE conversations SET harness_session = NULL WHERE id = ?").run(id);
    await log("turn-failed", "A turn failed: the engine stopped in the middle of it.");
    await send(threadId, text, row?.tainted !== 0);
  }

  /** Queues the answer to a stored message, and ends when it is posted or left for the next run. */
  function enqueue(ask: Ask): Promise<void> {
    const answered = typing(ask.threadId);
    const job = { kind: KIND, priority: PRIORITY, key: ask.threadId, payload: ask };
    return jobs.add(job, () => answer(ask, answered)).finally(answered);
  }

  return {
    /** Answers, or queues, what the last run of the engine left unanswered. */
    resume(): Promise<unknown> {
      // Taken and queued before anything new can be.
      const answers = jobs.takeLeft(KIND).map(({ payload, begun }) => {
        const ask = payload as Ask;
        return begun ? apologize(ask) : enqueue(ask);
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
