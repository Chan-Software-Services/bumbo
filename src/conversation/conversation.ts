// Talk about the to-do: a thread for each conversation, its stored turns and a model turn for each
// message of Daniel's.
import { readFileSync } from "node:fs";
import type { Door, DoorEvent } from "../door/port.ts";
import type { Log } from "../engine/activity.ts";
import type { Board } from "../engine/board.ts";
import type { Clock } from "../engine/clock.ts";
import type { JobQueue } from "../engine/jobs.ts";
import { queue } from "../engine/queue.ts";
import { type Answer, HarnessError, type HarnessFactory } from "../harness/port.ts";
import type { Home } from "../home/home.ts";
import type { Store } from "../store/store.ts";
import { turnOrigin, turnRole } from "../store/values.ts";
import type { Todo } from "../todo/todo.ts";
import type { Origin, ToolServer } from "../tools/server.ts";
import { bumboTools } from "../tools/tools.ts";

const INSTRUCTIONS = readFileSync(new URL("./instructions.md", import.meta.url), "utf8");

// Ahead of the engine's own jobs.
const PRIORITY = 0;
/** Discord shows the typing indicator for 10 seconds. */
const TYPING_EVERY = 8000;
const NAME_LENGTH = 40;

type Said = Extract<DoorEvent, { kind: "message" }>;

interface Turn {
  role: "daniel" | "bumbo" | "tool";
  origin: Origin;
  text: string;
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

export function conversation(deps: ConversationDeps): (message: Said) => Promise<void> {
  const { store, home, door, clock, log, todo, board, jobs, tools, harnessFactory } = deps;
  const { db } = store;
  // So that two messages reach the job queue in the order they came.
  const inOrder = queue();

  const rowOf = (threadId: string) =>
    db
      .prepare(
        "SELECT id, harness, harness_session, tainted FROM conversations WHERE thread_id = ?",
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

  function historyOf(id: number): Turn[] {
    return db
      .prepare("SELECT role, origin, text FROM turns WHERE conversation_id = ? ORDER BY id")
      .all(id)
      .map((row) => ({
        role: turnRole(row.role),
        origin: turnOrigin(row.origin),
        text: String(row.text),
      }));
  }

  function keep(id: number, { role, origin, text }: Turn): void {
    db.prepare(
      "INSERT INTO turns (conversation_id, at, role, origin, text) VALUES (?, ?, ?, ?, ?)",
    ).run(id, clock.now().toISOString(), role, origin, text);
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

  async function answer(threadId: string, said: string, answered: () => void): Promise<void> {
    const row = rowOf(threadId);
    const id = Number(row?.id);
    const history = historyOf(id);
    // Kept here and not on arrival, so that the turns stay in the order of the conversation.
    keep(id, { role: "daniel", origin: "daniel", text: said });

    let tainted = row?.tainted !== 0 || history.some(({ origin }) => origin === "outside");
    if (tainted) markTainted(id);
    const changes: string[] = [];
    const settings = home.settings;
    const turn = tools.open({
      tools: bumboTools({ home, todo, board, changed: (words) => changes.push(...words) }),
      taint: () => {
        tainted = true;
        markTainted(id);
      },
    });

    let reply: Answer | undefined;
    let failure: string | undefined;
    try {
      const harness = harnessFactory(settings);
      const last = row?.harness === settings.harness ? row.harness_session : undefined;
      const resume = typeof last === "string" ? last : undefined;
      const send = (from: string | undefined) =>
        harness.continueConversation({
          conversationId: threadId,
          resume: from,
          instructions: instructions(),
          message: from === undefined ? replayed(history, said) : said,
          tools: turn.access,
          timeoutMs: settings.turnTimeoutSeconds * 1000,
        });
      reply = await send(resume).catch((error: unknown) => {
        const gone = error instanceof HarnessError && error.kind === "expired";
        if (!gone || resume === undefined) throw error;
        return send(undefined);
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

    const words =
      reply?.text ??
      `I can't think right now (${failure}). Your list still works with the buttons and /todo.`;
    const receipt = changes.length > 0 ? `Changes: ${changes.join("; ")}` : "";
    keep(id, { role: "bumbo", origin: tainted ? "outside" : "code", text: words });
    if (receipt) keep(id, { role: "tool", origin: "code", text: receipt });
    if (reply) {
      db.prepare("UPDATE conversations SET harness = ?, harness_session = ? WHERE id = ?").run(
        settings.harness,
        reply.resume,
        id,
      );
    }
    db.prepare("UPDATE conversations SET last_at = ? WHERE id = ?").run(
      clock.now().toISOString(),
      id,
    );

    answered();
    const text = [words, receipt].filter(Boolean).join("\n\n");
    await door.reply(threadId, tainted ? { text, untrusted: true } : { text });
    if (failure !== undefined) await log("turn-failed", `A turn failed: ${failure}.`);
  }

  return async (message) => {
    const said = message.text.trim();
    if (!said) return;
    // In a box, so that the order waits for the message to be queued and not for its answer.
    const queued = await inOrder(async () => {
      const threadId = await threadOf(message);
      if (threadId === undefined) return undefined;
      open(threadId);
      const answered = typing(threadId);
      const job = { kind: "conversation", priority: PRIORITY, key: threadId };
      const done = jobs
        .add({ ...job, payload: { threadId, text: said } }, () => answer(threadId, said, answered))
        .finally(answered);
      return { done };
    });
    await queued?.done;
  };
}
