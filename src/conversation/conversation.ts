// Talk about the to-do: a thread for each conversation, its stored turns and a model turn for each
// message of Daniel's. A message is stored as it arrives, and its job outlasts a stop of the engine.
import { readFileSync } from "node:fs";
import type { Door } from "../door/port.ts";
import type { Log } from "../engine/activity.ts";
import type { Board } from "../engine/board.ts";
import type { Clock } from "../engine/clock.ts";
import type { JobQueue, Keep, Queued } from "../engine/jobs.ts";
import type { Pinger } from "../engine/ping.ts";
import { RESUMABLE } from "../engine/prune.ts";
import { isUnsafe, lastSelfCheck } from "../engine/selfcheck.ts";
import { type Answer, HarnessError, type HarnessFactory } from "../harness/port.ts";
import type { Home } from "../home/home.ts";
import { type Store, transaction } from "../store/store.ts";
import type { Todo } from "../todo/todo.ts";
import type { ToolServer } from "../tools/server.ts";
import { bumboTools } from "../tools/tools.ts";
import { type Ask, intake } from "./intake.ts";
import { receiptOf, type Turn, transcript } from "./transcript.ts";

const INSTRUCTIONS = readFileSync(new URL("./instructions.md", import.meta.url), "utf8");

const KIND = "conversation";
// Ahead of the engine's own jobs.
const PRIORITY = 0;
/** How long before the typing indicator ends it is shown again, in milliseconds. */
const TYPING_AHEAD = 2000;

export interface ConversationDeps {
  store: Store;
  home: Home;
  door: Door;
  clock: Clock;
  log: Log;
  todo: Todo;
  board: Board;
  jobs: JobQueue;
  pings: Pinger;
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

/** What a turn that a stop cut off is answered with. */
const CUT_OFF = cannotThink("unavailable");

/** An answer as its thread is told it, the receipt under the words. */
const posted = (words: string, changes: string[]) =>
  [words, receiptOf(changes)].filter(Boolean).join("\n\n");

export function conversation(deps: ConversationDeps) {
  const { store, home, door, clock, log, todo, board, jobs, pings, tools, harnessFactory } = deps;
  const { db } = store;
  const turns = transcript({ store, home, clock });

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
    const row = turns.rowOf(threadId);
    const id = Number(row?.id);
    const history = turns.historyOf(id, ask);
    const said = String(db.prepare("SELECT text FROM turns WHERE id = ?").get(ask)?.text);

    let tainted = row?.tainted !== 0 || history.some(({ origin }) => origin === "outside");
    if (tainted) turns.markTainted(id);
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
        turns.markTainted(id);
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
    // A tainted session chose what the receipt names, so it is no more to be trusted than the reply.
    const origin = tainted ? "outside" : "code";
    transaction(db, () => {
      keep({ ...job, changes, answer: turns.recordAnswer(id, { origin, text: words }, changes) });
      // A turn that failed leaves no session: it may hold half of the turn, or none of it, and the
      // next one is told everything by replay.
      db.prepare(
        "UPDATE conversations SET harness = ?, harness_session = ?, last_at = ? WHERE id = ?",
      ).run(settings.harness, reply?.resume ?? null, clock.now().toISOString(), id);
    });

    answered();
    // Said before the reply, which may fail too.
    if (failure !== undefined) await log("turn-failed", `A turn failed: ${failure}.`);
    await send(threadId, posted(words, changes), tainted);
  }

  /**
   * Answers for a turn that a crash cut off, with the model asked nothing again, as the turn may
   * have changed the list. An answer that was stored is posted, as the thread may not have it: a
   * crash after the post and before the job's end has it twice. Else Daniel gets the apology, with
   * the receipt of what the turn had changed.
   */
  async function pickUp({ threadId, changes = [], answer }: Ask): Promise<void> {
    const row = turns.rowOf(threadId);
    const id = Number(row?.id);
    const tainted = row?.tainted !== 0;
    const stored = db
      .prepare("SELECT text FROM turns WHERE id = ? AND conversation_id = ?")
      .get(answer ?? null, id);
    if (stored) return send(threadId, posted(String(stored.text), changes), tainted);

    transaction(db, () => turns.recordCutOff(id, CUT_OFF, changes));
    await log("turn-failed", "A turn failed: the engine stopped in the middle of it.");
    await send(threadId, posted(CUT_OFF, changes), tainted);
  }

  /** Runs a queued job, and ends when its answer is posted or left for the next start. */
  function run(ask: Ask, queued: Queued): Promise<void> {
    // Its answer is stored already, and only the post is left.
    if (ask.answer !== undefined) return jobs.run(queued, () => pickUp(ask));
    const answered = typing(ask.threadId);
    return jobs.run(queued, (keep) => answer(ask, keep, answered)).finally(answered);
  }

  const put = (ask: Ask): Queued =>
    jobs.put({ kind: KIND, priority: PRIORITY, key: ask.threadId, payload: ask });

  const { resume, message, gap, flush, stop } = intake({
    store,
    home,
    door,
    clock,
    log,
    pings,
    transcript: turns,
    answers: {
      put,
      run,
      goOn: ({ ask, begun }) => (begun ? pickUp(ask) : run(ask, put(ask))),
      left: () => jobs.left(KIND) as Ask[],
      takeLeft: () =>
        jobs.takeLeft(KIND).map(({ payload, begun }) => ({ ask: payload as Ask, begun })),
    },
    apology: CUT_OFF,
  });
  return { resume, message, gap, flush, stop };
}
