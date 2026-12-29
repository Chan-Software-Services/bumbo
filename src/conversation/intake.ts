// Taking in what Daniel writes: each message once, oldest first, whether the door handed it on or
// Bumbo was away when it was written. It is recorded in the transaction that queues its answer.
import type { Door, MessageRef, Written } from "../door/port.ts";
import type { Log } from "../engine/activity.ts";
import type { Clock } from "../engine/clock.ts";
import type { Queued } from "../engine/jobs.ts";
import type { Pinger } from "../engine/ping.ts";
import { queue } from "../engine/queue.ts";
import type { Home } from "../home/home.ts";
import { RESTORE_MARKER, RESTORED_WINDOW, readWindow } from "../store/restored.ts";
import { type Store, transaction } from "../store/store.ts";
import { type Exchange, exchanges, isAnswered } from "./exchanges.ts";
import type { Transcript } from "./transcript.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** How often in a row the door is asked for what was written, and how long after each failure. */
const TRIES = 5;
const TRY_AGAIN = 15_000;
const NAME_LENGTH = 40;

/** All that was written before this time is dealt with, so a catch-up takes in only what is later. */
const SINCE = "messages_since";
/** The restore marker whose catch-up is done. */
const RESTORE_SEEN = "restore_seen";
/** The restore marker whose saved jobs are settled, which they are before its catch-up is done. */
const RESTORE_SETTLED = "restore_settled";
/** The messages that were too old to answer, as they were set aside, until Daniel is told of them. */
const LATE = "late_messages";

type Said = Pick<Written, "ref" | "at" | "text" | "topLevel">;

/**
 * A job that answers: the thread, and the stored turn of the message it answers. As its turn goes on
 * it keeps what a start after a crash has to say for it.
 */
export interface Ask {
  threadId: string;
  turn: number;
  /** What the turn has changed so far, in the receipt's words. */
  changes?: string[];
  /** The stored turn of the answer, once there is one. */
  answer?: number;
}

/** A job that the last stop left. */
export interface LeftAsk {
  ask: Ask;
  /** Its turn had started, so it may have changed the list. */
  begun: boolean;
}

/** What has begun, and ends when its answers do. */
export interface Begun {
  done: Promise<void>;
}

export interface IntakeDeps {
  store: Store;
  home: Home;
  door: Door;
  clock: Clock;
  log: Log;
  pings: Pinger;
  transcript: Transcript;
  /** The jobs that answer. `put` is safe inside a transaction, and `run` is for after it. */
  answers: {
    put(ask: Ask): Queued;
    run(ask: Ask, queued: Queued): Promise<void>;
    /** Goes on with a job that the last stop left. */
    goOn(left: LeftAsk): Promise<void>;
    left(): Ask[];
    takeLeft(): LeftAsk[];
  };
  /** What Daniel is told of a turn that was cut off. */
  apology: string;
}

/** The first words of a text, on one line. */
const start = (text: string) =>
  [...text.trim().replace(/\s+/g, " ")].slice(0, NAME_LENGTH).join("");

const earliest = (...times: Date[]) => new Date(Math.min(...times.map(Number)));
const before = (at: Date, ms: number) => new Date(at.getTime() - ms);

export function intake(deps: IntakeDeps) {
  const { store, home, door, clock, log, pings, transcript, answers, apology } = deps;
  const { db, meta } = store;
  // So that two messages reach the job queue in the order they came.
  const inOrder = queue();
  // So that a sweep and a catch-up never both tell of the same old messages.
  const oneNotice = queue();
  // The messages whose thread would not open, each told once.
  const told = new Set<string>();
  let stopped = false;
  let endWait: (() => void) | undefined;
  /** Whether something that was written may still wait to be taken in. */
  let owed = false;

  const marker = meta.get(RESTORE_MARKER);
  if (meta.get(SINCE) === undefined) {
    // The first start that takes messages in: what was written before it is none of its own.
    transaction(db, () => {
      meta.set(SINCE, clock.now().toISOString());
      if (marker !== undefined) meta.set(RESTORE_SEEN, marker);
    });
  }
  // A release that is gone ran after this database was saved, and may have answered messages that
  // are not recorded here.
  let restored = marker !== undefined && marker !== meta.get(RESTORE_SEEN);
  const window = marker === undefined ? undefined : readWindow(meta.get(RESTORED_WINDOW), marker);
  const restoredBy = window?.to ?? clock.now();

  // The catch-up of the start is the first in the order, so that what arrives meanwhile waits.
  let begin = (): void => {};
  const begun = new Promise<void>((resolve) => {
    begin = resolve;
  });
  const first = inOrder(async () => {
    await begun;
    return caughtUp(TRIES);
  });

  const since = () => new Date(String(meta.get(SINCE)));

  /** Moves the time on to a minute before `at`, for messages that the door lists late. */
  function dealtWith(at: Date): void {
    const next = before(at, MINUTE);
    if (next > since()) meta.set(SINCE, next.toISOString());
  }

  const isTaken = ({ ref }: Said): boolean =>
    db.prepare("SELECT 1 FROM messages WHERE id = ?").get(ref.messageId) !== undefined;

  /** Records a message as taken in, with its stored turn when it has one. */
  function mark({ ref, at }: Said, turn: number | null): void {
    db.prepare("INSERT INTO messages (id, at, turn) VALUES (?, ?, ?)").run(
      ref.messageId,
      at.toISOString(),
      turn,
    );
  }

  /** Stores a message of Daniel's as a turn of the conversation `id`. */
  function recordSaid(id: number, said: Said): number {
    const turn = transcript.record(id, {
      role: "daniel",
      origin: "daniel",
      text: said.text.trim(),
    });
    mark(said, turn);
    return turn;
  }

  /** Opens the thread on a message, and says so in `#activity` the first time it cannot. */
  async function openThread({ ref, text }: Said): Promise<string> {
    try {
      return await door.startThread(ref, start(text));
    } catch (error) {
      if (!told.has(ref.messageId)) {
        told.add(ref.messageId);
        await log(
          "thread-failed",
          "A message has no answer yet: its thread could not be opened. It is tried again every minute.",
        );
      }
      throw error;
    }
  }

  /** Takes a message in, unless it is no talk to Bumbo or was taken in before. */
  async function take(said: Said): Promise<Begun | undefined> {
    if (stopped || !said.text.trim() || isTaken(said)) return undefined;
    if (!said.topLevel && !transcript.knows(said.ref.channelId)) return undefined;
    try {
      // The thread comes first: a message that has one and no record is taken in by the next start.
      const threadId = said.topLevel ? await openThread(said) : said.ref.channelId;
      const { ask, queued } = transaction(db, () => {
        const ask = { threadId, turn: recordSaid(transcript.open(threadId), said) };
        return { ask, queued: answers.put(ask) };
      });
      return { done: answers.run(ask, queued) };
    } catch (error) {
      owed = true;
      throw error;
    }
  }

  /** What was written since `from`, or nothing when the door cannot say or Bumbo stops first. */
  async function listed(from: Date, tries: number): Promise<Written[] | undefined> {
    for (let left = tries; !stopped; ) {
      try {
        const all = await door.writtenSince(from);
        return stopped ? undefined : all;
      } catch (error) {
        console.error(`Could not read what was written: ${(error as Error).message}`);
      }
      left -= 1;
      if (left === 0) break;
      await new Promise<void>((resolve) => {
        const cancel = clock.after(TRY_AGAIN, async () => resolve());
        endWait = () => {
          cancel();
          resolve();
        };
      });
    }
    if (!stopped && tries > 1) {
      await log(
        "catch-up-failed",
        "Could not read what was written while Bumbo was away. It is tried again every minute.",
      );
    }
    return undefined;
  }

  /**
   * Records the messages that a release from before this record took in, when one ran in between: it
   * stored their turns and no record of the messages. A turn is known by its text, or else, for a
   * message that was edited, by its time.
   */
  function claimOlder(all: Written[]): void {
    const unclaimed = ({ ref, at, threadId }: Written) => {
      const id = transcript.rowOf(threadId ?? ref.channelId)?.id;
      if (id === undefined) return [];
      return db
        .prepare(
          "SELECT id, at, text FROM turns WHERE conversation_id = ? AND role = 'daniel' AND at >= ? " +
            "AND id NOT IN (SELECT turn FROM messages WHERE turn IS NOT NULL) ORDER BY id",
        )
        .all(Number(id), before(at, MINUTE).toISOString());
    };
    const claims = (said: Written) => isDaniels(said) && said.at >= since() && !isTaken(said);
    transaction(db, () => {
      for (const said of all.filter(claims)) {
        const same = unclaimed(said).find(({ text }) => text === said.text.trim());
        if (same) mark(said, Number(same.id));
      }
      // The closest in time first, so that none takes the turn of another. A turn is stored within
      // moments of its message, so one from further away is another's, whose message is gone.
      const pairs = all
        .filter((said) => said.edited && claims(said))
        .flatMap((said) =>
          unclaimed(said).map(({ id, at }) => {
            const away = Math.abs(Date.parse(String(at)) - said.at.getTime());
            return { said, turn: Number(id), away };
          }),
        )
        .filter(({ away }) => away <= MINUTE)
        .sort((one, other) => one.away - other.away);
      const claimed = new Set<number>();
      for (const { said, turn } of pairs) {
        if (isTaken(said) || claimed.has(turn)) continue;
        claimed.add(turn);
        mark(said, turn);
      }
    });
  }

  /** As `catchUp`, and what fails in it is owed. */
  async function caughtUp(tries: number): Promise<Promise<void>[]> {
    try {
      return await catchUp(tries);
    } catch (error) {
      owed = true;
      console.error(`Could not catch up: ${(error as Error).message}`);
      return [];
    }
  }

  /** Takes in all that was written since the last message that was, and says what is being answered. */
  async function catchUp(tries: number): Promise<Promise<void>[]> {
    owed = false;
    const running: Promise<void>[] = [];
    // From before the oldest message whose answer was left, as the answers follow their messages.
    const from = restored ? before(earliest(since(), ...leftFrom()), HOUR) : since();
    const all = await listed(from, tries);
    if (!all) {
      owed = true;
      return running;
    }
    claimOlder(all);
    const putOff = new Set<Written>();
    if (restored) running.push(...(await settle(all, putOff)));

    const late: Written[] = [];
    for (const said of all) {
      if (stopped) break;
      if (!isDaniels(said) || said.at < since() || isTaken(said) || putOff.has(said)) continue;
      if (isLate(said)) {
        if (said.topLevel || transcript.knows(said.ref.channelId)) late.push(said);
      } else {
        // One that cannot be taken in holds up none of the others.
        const taken = await take(said).catch((error: Error) => {
          console.error(`Could not take a message in: ${error.message}`);
          return undefined;
        });
        if (taken) running.push(ended(taken.done));
      }
    }
    transaction(db, () => {
      setAside(late);
      if (stopped || owed) return;
      const newest = all.at(-1);
      if (newest) dealtWith(newest.at);
      if (restored && marker !== undefined) meta.set(RESTORE_SEEN, marker);
      restored = false;
    });
    await tellLate();
    return running;
  }

  const isDaniels = ({ own, userId, text }: Written): boolean =>
    !own && userId === home.settings.danielUserId && text.trim() !== "";

  const isLate = ({ at }: Said): boolean => at < before(clock.now(), DAY);

  /** Records messages that are too old to answer, with what Daniel is to be told of them. */
  function setAside(late: Said[]): void {
    if (late.length === 0) return;
    for (const said of late) mark(said, null);
    meta.set(LATE, JSON.stringify([...readLate(), ...late.map(({ ref }) => ref)]));
  }

  const readLate = (): MessageRef[] => JSON.parse(meta.get(LATE) ?? "[]");

  /** Tells Daniel of the messages that were set aside. What fails is told by a later sweep. */
  const tellLate = (): Promise<void> => oneNotice(postLate);

  async function postLate(): Promise<void> {
    const late = readLate();
    const [first] = late;
    if (!first) return;
    const [what, old, them, which] =
      late.length === 1
        ? ["a message", "is", "it", "The message"]
        : [`${late.length} messages`, "are", "them", "The first of them"];
    const text = `While I was away you wrote ${what} that ${old} more than a day old, so I did not answer ${them}. Write again what you still need.`;
    try {
      await pings.card(
        { text: `${text} ${which}:`, link: first },
        "Some of what you wrote was too old to answer.",
      );
      // Others may have been set aside while this was posted. A later sweep tells of them.
      const rest = readLate().slice(late.length);
      if (rest.length > 0) meta.set(LATE, JSON.stringify(rest));
      else meta.delete(LATE);
    } catch (error) {
      console.error(`Could not tell of old messages: ${(error as Error).message}`);
    }
  }

  /** When the messages were written whose answers were left. */
  const leftFrom = (): Date[] =>
    answers.left().flatMap(({ turn }) => {
      const row = db.prepare("SELECT at FROM messages WHERE turn = ?").get(turn);
      return row ? [new Date(String(row.at))] : [];
    });

  /**
   * After a rollback: settles each message that the release that is gone may have taken in, by what
   * its thread shows. One with an answer there is done. One with none may have changed the list, so
   * no turn is run for it: its thread gets the apology of a turn that was cut off, or, when it is
   * more than a day old, Daniel is told of it with the others that are. One whose thread does not
   * open is added to `putOff`, for the next catch-up to settle.
   */
  async function settle(all: Written[], putOff: Set<Written>): Promise<Promise<void>[]> {
    const inDoubt = new Set<Written>();
    for (const said of all) {
      if (!isDaniels(said) || said.at < since() || said.at > restoredBy || isTaken(said)) continue;
      // The release that is gone opened a thread before all else, and it ran only in the window.
      const untouched = window && said.at < window.from && said.topLevel && !said.threadId;
      const listens = said.topLevel || said.ours || transcript.knows(said.ref.channelId);
      if (untouched || !listens) continue;
      if (!said.threadId && said.topLevel && !isLate(said)) {
        try {
          said.threadId = await openThread(said);
        } catch (error) {
          owed = true;
          putOff.add(said);
          console.error(`Could not open a thread: ${(error as Error).message}`);
          continue;
        }
      }
      inDoubt.add(said);
    }

    const threads = Map.groupBy(
      all.filter((said) => said.own || (isDaniels(said) && !wasSetAside(said))),
      (said) => (said.topLevel ? said.threadId : said.ref.channelId),
    );
    const jobs: { ask: Ask; queued: Queued }[] = [];
    // One step, so that a crash leaves all of it to the next start or none.
    transaction(db, () => {
      const left = new Map(answers.takeLeft().map(({ ask }) => [ask.turn, ask]));
      const late: Written[] = [];
      const queueAnswer = (ask: Ask) => jobs.push({ ask, queued: answers.put(ask) });
      for (const [threadId, messages] of threads) {
        if (threadId === undefined) {
          // Too old to be given a thread.
          late.push(...messages.filter((said) => inDoubt.has(said)));
          continue;
        }
        for (const exchange of exchanges(messages, door.traits.messageLength)) {
          const asks = exchange.asked.flatMap((said) => {
            const ask = left.get(takenAs(said) ?? 0);
            if (ask) left.delete(ask.turn);
            return ask ?? [];
          });
          const doubted = exchange.asked.filter((said) => inDoubt.has(said));
          if (doubted.length === 0 && asks.length === 0) continue;
          const answered = isAnswered(exchange);
          const old = answered ? [] : doubted.filter(isLate);
          late.push(...old);
          const fresh = doubted.filter((said) => !old.includes(said));
          for (const ask of settled(threadId, exchange, { fresh, asks, answered }))
            queueAnswer(ask);
        }
      }
      // Whose message is no longer there.
      for (const ask of left.values()) queueAnswer(ask.answer ? ask : cutOff(ask, ask.changes));
      setAside(late.sort((one, other) => Number(one.at) - Number(other.at)));
      if (marker !== undefined) meta.set(RESTORE_SETTLED, marker);
    });
    if (jobs.length > 0) {
      await log("turn-failed", "A turn failed: the engine stopped in the middle of it.");
    }
    return jobs.map(({ ask, queued }) => ended(answers.run(ask, queued)));
  }

  const takenAs = ({ ref }: Said): number | undefined => {
    const row = db.prepare("SELECT turn FROM messages WHERE id = ?").get(ref.messageId);
    return row?.turn == null ? undefined : Number(row.turn);
  };

  const wasSetAside = (said: Said): boolean => isTaken(said) && takenAs(said) === undefined;

  /** Stores an exchange that this database does not know, and gives what is still to be posted. */
  function settled(
    threadId: string,
    { asked, answers: given }: Exchange,
    { fresh, asks, answered }: { fresh: Written[]; asks: Ask[]; answered: boolean },
  ): Ask[] {
    // The answers come in the order of the messages, and some are stored here already.
    const open = asks.filter(({ answer }) => answer === undefined).map(({ turn }) => turn);
    const known = asked.map((said) => isTaken(said) && !open.includes(takenAs(said) ?? 0));
    const unknown = fresh.length + open.length > 0 ? given.filter((_, i) => !known[i]) : [];
    if (fresh.length + unknown.length > 0) {
      const id = transcript.open(threadId);
      for (const said of fresh) recordSaid(id, said);
      for (const text of unknown) {
        // What the answer was made from is not known here, so it is trusted no more than that.
        transcript.record(id, { role: "bumbo", origin: "outside", text });
        transcript.markTainted(id);
      }
      transcript.forgetSession(id);
    }
    if (answered) return [];
    // With no message in doubt, an answer that is stored is posted as it is, unless the thread has
    // one in its place, and the apology is for the other messages.
    const stored = fresh.length === 0 ? asks.filter(({ answer }) => answer !== undefined) : [];
    const rest = asks.filter((ask) => !stored.includes(ask));
    const unposted = stored.filter(
      ({ turn }) => given.length <= asked.findIndex((said) => takenAs(said) === turn),
    );
    const cut = asked.filter((said) => {
      const turn = takenAs(said);
      return fresh.includes(said) || rest.some((ask) => ask.turn === turn);
    });
    const turn = cut.map(takenAs).at(-1);
    if (turn === undefined) return unposted;
    // An answer in the thread may be to any of them, so each is named.
    const names = asked.length > 1 ? cut.map(({ text }) => `"${start(text)}"`) : [];
    const changes = rest.flatMap((ask) => ask.changes ?? []);
    return [...unposted, cutOff({ threadId, turn }, changes, names)];
  }

  /** Stores the word that turns were cut off, and gives the job that posts it. */
  function cutOff({ threadId, turn }: Ask, changes: string[] = [], names: string[] = []): Ask {
    const id = transcript.open(threadId);
    const about = names.length > 0 ? `\n\nI did not finish: ${names.join(", ")}.` : "";
    const answer = transcript.recordCutOff(id, apology + about, changes);
    return { threadId, turn, changes, answer };
  }

  /** Ends as `answer` does, and says when it failed. */
  const ended = (answer: Promise<void>): Promise<void> =>
    answer.catch((error: Error) => {
      console.error(`Could not answer a message: ${error.message}`);
    });

  return {
    /** Goes on with what the last stop left, then catches up. Ends when all of it is answered. */
    async resume(): Promise<void> {
      // Queued before anything new can be. After a rollback the catch-up settles the saved ones, and
      // those that are left once it has are this release's own.
      const unsettled = restored && meta.get(RESTORE_SETTLED) !== marker;
      const left = unsettled ? [] : answers.takeLeft().map((job) => ended(answers.goOn(job)));
      begin();
      await Promise.all([...left, ...(await first)]);
    },

    /** Takes a message in as it arrives, and ends when it is answered. */
    async message(said: Said): Promise<void> {
      // In a box, so that the order waits for the message to be queued and not for its answer.
      const begun = await inOrder(async () => {
        const taken = await take(said);
        if (taken && !owed) dealtWith(said.at);
        return taken;
      });
      await begun?.done;
    },

    /** Catches up on a time whose messages the door did not hand on. */
    async gap(): Promise<void> {
      owed = true;
      await Promise.all(await inOrder(() => caughtUp(TRIES)));
    },

    /** Tries again what could not be told or taken in. Ends before the answers do. */
    async flush(): Promise<Begun> {
      if (stopped) return { done: Promise.resolve() };
      await tellLate();
      const running = owed ? await inOrder(() => caughtUp(1)) : [];
      return { done: Promise.all(running).then(() => {}) };
    },

    /** Takes nothing more in: what is written from here on is for the next start. */
    stop(): void {
      stopped = true;
      begin();
      endWait?.();
    },
  };
}
