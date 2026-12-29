// The board: the brief and the cards as they stand behind the door.
import { briefMessage, isBriefOf } from "../brief/brief.ts";
import { closed, NO_ANSWER, question, receipt } from "../brief/card.ts";
import { type CardSubject, parseSubject, subjectText } from "../brief/ids.ts";
import { guardMessage } from "../door/guard.ts";
import { type Door, type Message, MessageGone, type MessageRef } from "../door/port.ts";
import type { Home } from "../home/home.ts";
import type { Store } from "../store/store.ts";
import { type Day, shortDay, weekdayDay } from "../todo/dates.ts";
import type { DayFile, Item } from "../todo/format.ts";
import { Refusal } from "../todo/refusal.ts";
import type { Todo } from "../todo/todo.ts";
import { said } from "../updater/start.ts";
import type { Log } from "./activity.ts";
import type { Clock } from "./clock.ts";
import { queue } from "./queue.ts";

/** The condition that finds the open cards that are about a release. */
export const OPEN_RELEASE_CARDS =
  "state = 'open' AND kind IN ('update', 'update-failed', 'needs-install')";

// How far back a post is looked for that was sent before its row was written.
const LOOK_BACK = 20;

export interface BoardDeps {
  store: Store;
  home: Home;
  door: Door;
  clock: Clock;
  log: Log;
  todo: Todo;
}

export type Board = ReturnType<typeof board>;

interface Card {
  id: number;
  subject: CardSubject;
  ref: MessageRef;
}

export function board({ store, home, door, clock, log, todo }: BoardDeps) {
  const { db } = store;
  // One write to the door at a time, or a change made while the brief was going out would miss it.
  const inTurn = queue();
  // Whether the door may show less than is so: after a start, and after an edit that failed.
  let stale = true;

  const guardOptions = () => ({
    danielUserId: home.settings.danielUserId ?? "",
    traits: door.traits,
  });

  const openThreeDayCards = (): Card[] =>
    db
      .prepare(
        "SELECT id, subject, channel_id, message_id FROM cards " +
          "WHERE kind = 'three-day' AND state = 'open' ORDER BY id",
      )
      .all()
      .map((row) => ({
        id: Number(row.id),
        subject: parseSubject(String(row.subject)),
        ref: refOf(row),
      }));

  // A release's card shows nothing of the to-do, so a refresh only asks whether it is there.
  const openReleaseCards = (): Pick<Card, "id" | "ref">[] =>
    db
      .prepare(
        `SELECT id, channel_id, message_id FROM cards WHERE ${OPEN_RELEASE_CARDS} ORDER BY id`,
      )
      .all()
      .map((row) => ({ id: Number(row.id), ref: refOf(row) }));

  const refOf = (row: Record<string, unknown>): MessageRef => ({
    channelId: String(row.channel_id),
    messageId: String(row.message_id),
  });

  const givenUp = (id: number): boolean =>
    db.prepare("SELECT 1 FROM cards WHERE id = ? AND gone_at IS NOT NULL").get(id) !== undefined;

  function waitingCards(): number {
    const open = db.prepare("SELECT COUNT(*) AS n FROM cards WHERE state = 'open'").get();
    return Number(open?.n);
  }

  const itemOf = (file: DayFile, number: number): Item | undefined =>
    file.items.find((item) => item.number === number);

  function brief(day: Day) {
    const late = db
      .prepare("SELECT detail FROM firings WHERE trigger = 'brief' AND period = ?")
      .get(day)?.detail;
    const file = todo.read();
    return briefMessage(file, {
      zone: home.settings.zone,
      openCards: waitingCards(),
      late: typeof late === "string" ? late : undefined,
      ...guardOptions(),
    });
  }

  const hasBrief = (day: Day): boolean =>
    db.prepare("SELECT 1 FROM day_posts WHERE day = ?").get(day) !== undefined;

  const sentBrief = async (day: Day) =>
    (await door.recentOwnPosts("brief", LOOK_BACK)).find(({ text }) => isBriefOf(day, text));

  async function keepBrief(day: Day, ref: MessageRef, threadId: string | undefined): Promise<void> {
    const thread = threadId ?? (await door.startThread(ref, shortDay(day)));
    db.prepare(
      "INSERT INTO day_posts (day, channel_id, message_id, thread_id) VALUES (?, ?, ?, ?)",
    ).run(day, ref.channelId, ref.messageId, thread);
  }

  /** `retry` says that an earlier try may have sent some of it already. */
  async function postBrief(day: Day, late: string | undefined, retry: boolean): Promise<void> {
    if (hasBrief(day)) return;
    const sent = retry ? await sentBrief(day) : undefined;
    // Kept with the firing, so that every later edit of the brief says it too.
    if (late && !sent) {
      db.prepare("UPDATE firings SET detail = ? WHERE trigger = 'brief' AND period = ?").run(
        late,
        day,
      );
    }
    await keepBrief(day, sent?.ref ?? (await door.post("brief", brief(day))), sent?.threadId);
    // What was found may be older than the to-do.
    stale ||= sent !== undefined;
  }

  /** The brief of a day that is over: kept if it went out, and left as it was sent. */
  async function adoptBrief(day: Day): Promise<boolean> {
    if (hasBrief(day)) return true;
    const sent = await sentBrief(day);
    if (sent) await keepBrief(day, sent.ref, sent.threadId);
    return sent !== undefined;
  }

  /** Puts an item to Daniel, and returns it, unless it needs no asking any more. */
  async function postCard(subject: CardSubject, retry: boolean): Promise<Item | undefined> {
    const key = subjectText(subject);
    const asked = db.prepare("SELECT 1 FROM cards WHERE kind = 'three-day' AND subject = ?");
    if (asked.get(key)) return undefined;
    const file = todo.read();
    // A closed item is not carried to the next day, so a day that is over is read from its own file.
    const record = subject.day < file.day ? todo.readDay(subject.day) : file;
    const item = (record && itemOf(record, subject.number)) ?? itemOf(file, subject.number);
    if (!item) return undefined;
    const message = question(item, subject.day);
    const sent = retry ? await sentCard(message) : undefined;
    // A card already sent gets its row even when its item is closed or its day is over, or its
    // buttons would stay.
    if (!sent && (subject.day !== file.day || receipt(item, subject.day))) return undefined;
    const ref = sent ?? (await door.post("needsYou", message));
    db.prepare(
      "INSERT INTO cards (kind, subject, channel_id, message_id, state, created_at) " +
        "VALUES ('three-day', ?, ?, ?, 'open', ?)",
    ).run(key, ref.channelId, ref.messageId, clock.now().toISOString());
    // The brief says how many cards wait.
    stale = true;
    return item;
  }

  async function sentCard(message: Message): Promise<MessageRef | undefined> {
    // What was sent is what the guard made of it.
    const written = guardMessage(message, guardOptions()).text;
    const posts = await door.recentOwnPosts("needsYou", LOOK_BACK);
    return posts.find((post) => post.text === written)?.ref;
  }

  /** Edits a message, and says false when the door no longer has it, which no later try changes. */
  async function edited(ref: MessageRef, message: Message): Promise<boolean> {
    try {
      await door.edit(ref, message);
      return true;
    } catch (error) {
      if (error instanceof MessageGone) return false;
      throw error;
    }
  }

  // A card whose message is gone waits for no answer, and is owed nothing.
  async function giveUp(id: number): Promise<void> {
    const now = clock.now().toISOString();
    db.prepare(
      "UPDATE cards SET state = CASE state WHEN 'open' THEN 'void' ELSE state END, " +
        "answered_at = COALESCE(answered_at, ?), owed = NULL, gone_at = ? WHERE id = ?",
    ).run(now, now, id);
    const row = db.prepare("SELECT kind, subject FROM cards WHERE id = ?").get(id);
    const subject = String(row?.subject);
    if (row?.kind === "three-day") {
      const item = parseSubject(subject);
      const line = `Gave up on the card about item ${item.number}: its message is gone.`;
      return log("gone", line, { ...item });
    }
    // No release keeps it as its card, so that no later step edits the message again.
    db.prepare("UPDATE releases SET card_id = NULL WHERE card_id = ?").run(id);
    const line = `Gave up on the card about release ${subject}: its message is gone.`;
    await log("gone", line, { release: subject });
  }

  /** Makes the edit a card is owed, and says false when its message is gone. */
  async function settle(id: number): Promise<boolean> {
    const row = db.prepare("SELECT channel_id, message_id, owed FROM cards WHERE id = ?").get(id);
    if (!row || row.owed === null) return true;
    if (!(await edited(refOf(row), closed(String(row.owed))))) {
      await giveUp(id);
      return false;
    }
    db.prepare("UPDATE cards SET owed = NULL WHERE id = ?").run(id);
    return true;
  }

  // The row first: how the card ended is so whether or not the door takes the edit.
  function closeRow(
    id: number,
    state: "answered" | "void",
    words: string,
    answer: string | null,
  ): void {
    db.prepare(
      "UPDATE cards SET state = ?, answer = ?, answered_at = ?, owed = ? WHERE id = ?",
    ).run(state, answer, clock.now().toISOString(), words, id);
  }

  async function close(
    id: number,
    state: "answered" | "void",
    words: string,
    answer: string | null,
  ): Promise<void> {
    closeRow(id, state, words, answer);
    await settle(id);
  }

  /**
   * Makes an edit asked for from outside the board. A refusal is logged, and what a card is still
   * owed waits for a later refresh.
   */
  async function tried<T>(edit: () => Promise<T>): Promise<T | undefined> {
    try {
      return await edit();
    } catch (error) {
      stale = true;
      console.error(`Could not rewrite a release's card: ${said(error)}`);
      return undefined;
    }
  }

  /** Takes the buttons off a message, whose card may be owed other words or nothing. */
  async function takeButtons(ref: MessageRef, words: string): Promise<void> {
    const card = db
      .prepare("SELECT id, state, owed FROM cards WHERE channel_id = ? AND message_id = ?")
      .get(ref.channelId, ref.messageId);
    if (card && card.owed !== null) await settle(Number(card.id));
    // A card closed with its edit kept, and owed nothing now, has its last words up, and no buttons.
    else if (card && card.state !== "open") return;
    else if (!(await edited(ref, closed(words))) && card) await giveUp(Number(card.id));
  }

  async function showCard(file: DayFile, card: Card): Promise<void> {
    const { number, day } = card.subject;
    const over = day < file.day;
    // A day that is over has its answers in its own file: what was done or dropped stays there.
    const record = over ? todo.readDay(day) : file;
    const item = record && itemOf(record, number);
    const words = item && receipt(item, day);
    if (words) await close(card.id, "answered", words, words);
    else if (over) await close(card.id, "void", NO_ANSWER, null);
    else if (!item) await close(card.id, "answered", "No longer on your list.", null);
    else if (!(await edited(card.ref, question(item, file.day)))) await giveUp(card.id);
  }

  // A card's row may be behind the to-do, so both say whether a press can still answer it.
  function isAsking(subject: CardSubject): boolean {
    const open = db
      .prepare("SELECT 1 FROM cards WHERE kind = 'three-day' AND subject = ? AND state = 'open'")
      .get(subjectText(subject));
    if (!open) return false;
    let file: DayFile;
    try {
      file = todo.read();
    } catch (error) {
      // The change that was asked for then says why the to-do cannot be read.
      if (error instanceof Refusal) return true;
      throw error;
    }
    const item = itemOf(file, subject.number);
    return subject.day >= file.day && item !== undefined && !receipt(item, subject.day);
  }

  async function editBrief(day: Day): Promise<void> {
    const post = db
      .prepare("SELECT channel_id, message_id FROM day_posts WHERE day = ? AND gone_at IS NULL")
      .get(day);
    if (!post || (await edited(refOf(post), brief(day)))) return;
    db.prepare("UPDATE day_posts SET gone_at = ? WHERE day = ?").run(
      clock.now().toISOString(),
      day,
    );
    const line = `Gave up on the brief for ${weekdayDay(day)}: its message is gone.`;
    await log("gone", line, { day });
  }

  async function giveUpIfGone({ id, ref }: Pick<Card, "id" | "ref">): Promise<void> {
    if (!(await door.has(ref))) await giveUp(id);
  }

  // One message the door fails on must not leave the others as they were.
  async function each<T>(things: T[], work: (thing: T) => Promise<unknown>): Promise<void> {
    const failures: unknown[] = [];
    for (const thing of things) {
      await work(thing).catch((error: unknown) => failures.push(error));
    }
    if (failures.length > 0) throw failures[0];
  }

  // The cards first: the brief counts those still open.
  async function showToDo(): Promise<void> {
    const file = todo.read();
    await each(
      [...openThreeDayCards().map((card) => () => showCard(file, card)), () => editBrief(file.day)],
      (edit) => edit(),
    );
  }

  /**
   * Makes the edits closed cards are still owed, looks for every open release card's message, then
   * edits every open three-day card and the day's brief to the to-do as it is now. A card of a day
   * that is over, and has no answer there, turns void, and so does a card still waiting for an
   * answer whose message is gone.
   */
  async function refresh(): Promise<void> {
    stale = true;
    // Listed before any card is closed, so that no edit is tried twice in one refresh.
    const owing = db.prepare("SELECT id FROM cards WHERE owed IS NOT NULL ORDER BY id").all();
    // The owed edits and the looks need no to-do, so one that cannot be read does not hold them.
    const owed = owing.map((card) => () => settle(Number(card.id)));
    const looks = openReleaseCards().map((card) => () => giveUpIfGone(card));
    await each([...owed, ...looks, showToDo], (step) => step());
    stale = false;
  }

  return {
    /** `late` is the line that marks a morning brief going out after noon. */
    postBrief: (day: Day, late: string | undefined, retry: boolean) =>
      inTurn(() => postBrief(day, late, retry)),
    adoptBrief: (day: Day) => inTurn(() => adoptBrief(day)),
    postCard: (subject: CardSubject, retry: boolean) => inTurn(() => postCard(subject, retry)),
    refresh: () => inTurn(refresh),
    /** Makes good what the door may be behind on. */
    mend: () =>
      inTurn(async () => {
        if (stale) await refresh();
      }),
    /**
     * Closes a card and rewrites its message without buttons, and says whether the door took the
     * rewrite.
     */
    closeCard: (id: number, state: "answered" | "void", words: string, answer: string) =>
      inTurn(async () => {
        // A refresh this waited behind may have given up on the card since it was read.
        if (givenUp(id)) return false;
        closeRow(id, state, words, answer);
        return (await tried(() => settle(id))) === true;
      }),
    takeButtons: (ref: MessageRef, words: string) =>
      inTurn(async () => {
        await tried(() => takeButtons(ref, words));
      }),
    isAsking,
    /** How many cards wait for Daniel. */
    waitingCards,
  };
}
