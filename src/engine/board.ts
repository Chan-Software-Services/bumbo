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
import { outboundScan } from "../door/guard.ts";
import type { Door, Message, MessageRef } from "../door/port.ts";
import type { Home } from "../home/home.ts";
import type { Store } from "../store/store.ts";
import { type Day, shortDay } from "../todo/dates.ts";
import type { DayFile, Item } from "../todo/format.ts";
import type { openTodo } from "../todo/todo.ts";
import type { Clock } from "./clock.ts";

// How far back a post is looked for that was sent before its row was written.
const LOOK_BACK = 20;

export interface BoardDeps {
  store: Store;
  home: Home;
  door: Door;
  clock: Clock;
  todo: ReturnType<typeof openTodo>;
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
  let turn: Promise<unknown> = Promise.resolve();
  // Whether Discord may show less than is so: after a start, and after an edit that failed.
  let stale = true;

  function inTurn<T>(work: () => Promise<T>): Promise<T> {
    const next = turn.then(work);
    turn = next.catch(() => {});
    return next;
  }

  const danielUserId = () => home.settings.danielUserId ?? "";

  const openCards = (): number =>
    Number(db.prepare("SELECT COUNT(*) AS n FROM cards WHERE state = 'open'").get()?.n);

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
        ref: { channelId: String(row.channel_id), messageId: String(row.message_id) },
      }));

  const itemOf = (file: DayFile, number: number): Item | undefined =>
    file.items.find((item) => item.number === number);

  function brief(day: Day) {
    const late = db
      .prepare("SELECT detail FROM firings WHERE trigger = 'brief' AND period = ?")
      .get(day)?.detail;
    return briefMessage(todo.read(), {
      zone: home.settings.zone,
      openCards: openCards(),
      downAt: typeof late === "string" ? late : undefined,
      danielUserId: danielUserId(),
    });
  }

  /** `retry` says that an earlier try may have sent some of it already. */
  async function postBrief(day: Day, downAt: string | undefined, retry: boolean): Promise<void> {
    if (db.prepare("SELECT 1 FROM day_posts WHERE day = ?").get(day)) return;
    const sent = retry
      ? (await door.recentOwnPosts("brief", LOOK_BACK)).find(({ text }) => isBriefOf(day, text))
      : undefined;
    // Kept with the firing, so that every later edit of the brief says it too.
    if (downAt && !sent) {
      db.prepare("UPDATE firings SET detail = ? WHERE trigger = 'brief' AND period = ?").run(
        downAt,
        day,
      );
    }
    const ref = sent?.ref ?? (await door.post("brief", brief(day)));
    const threadId = sent?.threadId ?? (await door.startThread(ref, shortDay(day)));
    db.prepare(
      "INSERT INTO day_posts (day, channel_id, message_id, thread_id) VALUES (?, ?, ?, ?)",
    ).run(day, ref.channelId, ref.messageId, threadId);
    // What was found may be older than the to-do.
    stale ||= sent !== undefined;
  }

  /** Puts an item to Daniel, and returns it, unless it needs no asking any more. */
  async function postCard(subject: CardSubject, retry: boolean): Promise<Item | undefined> {
    const key = subjectText(subject);
    const asked = db.prepare("SELECT 1 FROM cards WHERE kind = 'three-day' AND subject = ?");
    if (asked.get(key)) return undefined;
    const file = todo.read();
    const item = itemOf(file, subject.number);
    if (!item) return undefined;
    const message = question(item, subject.day);
    const sent = retry ? await sentCard(message) : undefined;
    // A card already sent gets its row whatever became of the item, or its buttons would stay.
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

  async function sentCard({ text }: Message): Promise<MessageRef | undefined> {
    // What was sent is what the guard made of it.
    const written = outboundScan(text, { danielUserId: danielUserId() });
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
    const item = itemOf(file, card.subject.number);
    const today = card.subject.day === file.day;
    if (!item) {
      if (today) await close(card, "answered", "No longer on your list.", null);
      return;
    }
    const words = receipt(item, card.subject.day);
    if (words) await close(card, "answered", words, words);
    else if (today) await door.edit(card.ref, question(item, file.day));
  }

  async function editBrief(day: Day): Promise<void> {
    const post = db.prepare("SELECT channel_id, message_id FROM day_posts WHERE day = ?").get(day);
    if (!post) return;
    const ref = { channelId: String(post.channel_id), messageId: String(post.message_id) };
    await door.edit(ref, brief(day));
  }

  // One message that cannot be edited must not leave the others as they were.
  async function each<T>(things: T[], work: (thing: T) => Promise<void>): Promise<void> {
    const failures: unknown[] = [];
    for (const thing of things) {
      await work(thing).catch((error: unknown) => failures.push(error));
    }
    if (failures.length > 0) throw failures[0];
  }

  /** Edits every open card and the day's brief to the to-do as it is now. */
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

  /** At the day's end: the cards of earlier days that got no answer turn void. */
  async function endCards(): Promise<void> {
    await refresh();
    const { day } = todo.read();
    const unanswered = openThreeDayCards().filter((card) => card.subject.day < day);
    await each(unanswered, (card) => close(card, "void", NO_ANSWER, null));
  }

  return {
    /** `downAt` is the brief's time, when it is late because Bumbo was down then. */
    postBrief: (day: Day, downAt: string | undefined, retry: boolean) =>
      inTurn(() => postBrief(day, downAt, retry)),
    postCard: (subject: CardSubject, retry: boolean) => inTurn(() => postCard(subject, retry)),
    refresh: () => inTurn(refresh),
    /** Makes good what Discord may be behind on. */
    mend: () =>
      inTurn(async () => {
        if (stale) await refresh();
      }),
    endCards: () => inTurn(endCards),
    isOpen: (subject: CardSubject): boolean =>
      db
        .prepare("SELECT 1 FROM cards WHERE kind = 'three-day' AND subject = ? AND state = 'open'")
        .get(subjectText(subject)) !== undefined,
  };
}
