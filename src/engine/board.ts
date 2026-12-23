// The board: the brief and the cards as they stand on Discord.
import { briefMessage, isBriefOf } from "../brief/brief.ts";
import {
  type CardSubject,
  closed,
  NO_ANSWER,
  parseSubject,
  question,
  receipt,
  subjectText,
} from "../brief/card.ts";
import { guardMessage } from "../door/guard.ts";
import type { Door, Message, MessageRef } from "../door/port.ts";
import type { Home } from "../home/home.ts";
import type { Store } from "../store/store.ts";
import { type Day, shortDay } from "../todo/dates.ts";
import type { DayFile, Item } from "../todo/format.ts";
import { Refusal } from "../todo/refusal.ts";
import type { Todo } from "../todo/todo.ts";
import type { Clock } from "./clock.ts";
import { queue } from "./queue.ts";

// How far back a post is looked for that was sent before its row was written.
const LOOK_BACK = 20;

export interface BoardDeps {
  store: Store;
  home: Home;
  door: Door;
  clock: Clock;
  todo: Todo;
}

export type Board = ReturnType<typeof board>;

interface Card {
  id: number;
  subject: CardSubject;
  ref: MessageRef;
}

export function board({ store, home, door, clock, todo }: BoardDeps) {
  const { db } = store;
  // One write to Discord at a time, or a change made while the brief was going out would miss it.
  const inTurn = queue();
  // Whether Discord may show less than is so: after a start, and after an edit that failed.
  let stale = true;

  const danielUserId = () => home.settings.danielUserId ?? "";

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

  const refOf = (row: Record<string, unknown>): MessageRef => ({
    channelId: String(row.channel_id),
    messageId: String(row.message_id),
  });

  // A card whose day is over waits for no answer, even while its message cannot be edited.
  function waitingCards(today: Day): number {
    const open = db.prepare("SELECT COUNT(*) AS n FROM cards WHERE state = 'open'").get();
    const over = openThreeDayCards().filter((card) => card.subject.day < today);
    return Number(open?.n) - over.length;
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
      openCards: waitingCards(file.day),
      late: typeof late === "string" ? late : undefined,
      danielUserId: danielUserId(),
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
    const written = guardMessage(message, { danielUserId: danielUserId() }).text;
    const posts = await door.recentOwnPosts("needsYou", LOOK_BACK);
    return posts.find((post) => post.text === written)?.ref;
  }

  async function close(
    card: Card,
    state: "answered" | "void",
    words: string,
    answer: string | null,
  ): Promise<void> {
    await door.edit(card.ref, closed(words));
    db.prepare("UPDATE cards SET state = ?, answer = ?, answered_at = ? WHERE id = ?").run(
      state,
      answer,
      clock.now().toISOString(),
      card.id,
    );
  }

  async function showCard(file: DayFile, card: Card): Promise<void> {
    const { number, day } = card.subject;
    const over = day < file.day;
    // A day that is over has its answers in its own file: what was done or dropped stays there.
    const record = over ? todo.readDay(day) : file;
    const item = record && itemOf(record, number);
    const words = item && receipt(item, day);
    if (words) await close(card, "answered", words, words);
    else if (over) await close(card, "void", NO_ANSWER, null);
    else if (!item) await close(card, "answered", "No longer on your list.", null);
    else await door.edit(card.ref, question(item, file.day));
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
    const post = db.prepare("SELECT channel_id, message_id FROM day_posts WHERE day = ?").get(day);
    if (!post) return;
    await door.edit(refOf(post), brief(day));
  }

  // One message that cannot be edited must not leave the others as they were.
  async function each<T>(things: T[], work: (thing: T) => Promise<void>): Promise<void> {
    const failures: unknown[] = [];
    for (const thing of things) {
      await work(thing).catch((error: unknown) => failures.push(error));
    }
    if (failures.length > 0) throw failures[0];
  }

  /**
   * Edits every open card and the day's brief to the to-do as it is now.
   * A card of a day that is over, and has no answer there, turns void.
   */
  async function refresh(): Promise<void> {
    stale = true;
    const file = todo.read();
    // The cards first: the brief counts those still open.
    await each(
      [...openThreeDayCards().map((card) => () => showCard(file, card)), () => editBrief(file.day)],
      (edit) => edit(),
    );
    stale = false;
  }

  return {
    /** `late` is the line that marks a morning brief going out after noon. */
    postBrief: (day: Day, late: string | undefined, retry: boolean) =>
      inTurn(() => postBrief(day, late, retry)),
    adoptBrief: (day: Day) => inTurn(() => adoptBrief(day)),
    postCard: (subject: CardSubject, retry: boolean) => inTurn(() => postCard(subject, retry)),
    refresh: () => inTurn(refresh),
    /** Makes good what Discord may be behind on. */
    mend: () =>
      inTurn(async () => {
        if (stale) await refresh();
      }),
    isAsking,
    /** How many cards wait for Daniel on `today`. */
    waitingCards,
  };
}
