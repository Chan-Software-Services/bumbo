// What a command, a press, a pick or a box does: the change, its receipt and the brief's edit.
import { IANAZone } from "luxon";
import { listText } from "../brief/brief.ts";
import {
  type ButtonId,
  type CardSubject,
  readBox,
  readButton,
  readMenu,
  writeId,
} from "../brief/ids.ts";
import { receiptOf } from "../brief/receipt.ts";
import type { DoorEvent, DoorTraits, Modal, Respond } from "../door/port.ts";
import type { Home } from "../home/home.ts";
import type { Settings } from "../home/settings.ts";
import type { Store } from "../store/store.ts";
import { Refusal } from "../todo/refusal.ts";
import type { Todo } from "../todo/todo.ts";
import type { Log } from "./activity.ts";
import type { Board } from "./board.ts";
import type { Refusals } from "./refusals.ts";
import { releaseTag } from "./release.ts";
import { lastSelfCheck, type SelfCheck } from "./selfcheck.ts";
import type { Walk } from "./walk.ts";

// An add box holds this many items.
const AT_MOST = 20;

const OUT_OF_DATE = "This card is out of date.";

const addBox = (traits: DoorTraits): Modal => ({
  customId: writeId({ of: "brief", action: "add" }),
  title: "Add to the to-do",
  fields: [
    {
      id: "items",
      label: `One item per line, at most ${AT_MOST}`,
      style: "paragraph",
      required: true,
      maxLength: traits.fieldLength,
    },
  ],
});

const DATE_BOX: Modal = {
  customId: writeId({ of: "brief", action: "date" }),
  title: "Put an item away until a day",
  fields: [
    { id: "number", label: "Number", style: "short", required: true, maxLength: 10 },
    { id: "day", label: "Day", style: "short", required: true, maxLength: 20 },
  ],
};

const cardDateBox = (subject: CardSubject): Modal => ({
  customId: writeId({ of: "card-date", subject }),
  title: "Put it away until a day",
  fields: [{ id: "day", label: "Day", style: "short", required: true, maxLength: 20 }],
});

type Command = Extract<DoorEvent, { kind: "command" }>;
type Said = Extract<DoorEvent, { kind: "message" }>;
/** What someone does with a command, a button, a menu or a box. */
type Interaction = Exclude<DoorEvent, { kind: "message" | "gap" }>;
type Press = Extract<DoorEvent, { kind: "button" }>;

export interface HandlerDeps {
  store: Store;
  home: Home;
  log: Log;
  /** Records that someone who is not Daniel tried something. */
  refusedStranger: Refusals["stranger"];
  todo: Todo;
  /** The traits of the door that the answers go to. */
  traits: DoorTraits;
  board: Board;
  talk: {
    /** Takes what Daniel says, and resolves once it is answered or left for the next start. */
    message: (message: Said) => Promise<void>;
    /** Takes in what the door did not hand on, and resolves as `message` does. */
    gap: () => Promise<void>;
  };
  /** Checks the harness the settings name; nothing when the engine stops first. */
  selfCheck: () => Promise<SelfCheck | undefined>;
  /** Walks the home with the harness the settings name; nothing when the engine stops first. */
  walk: () => Promise<Walk | undefined>;
  /** Answers a press on a release's card. */
  releasePress: (press: Press, id: Extract<ButtonId, { of: "release" }>) => Promise<void>;
}

/** What the activity log calls an event someone tried. */
function attempted(event: Interaction): string {
  switch (event.kind) {
    case "command":
      return `/${event.name} ${event.subcommand}`;
    case "button":
      return `a press of ${event.customId}`;
    case "select":
      return `a pick on ${event.customId}`;
    case "modal":
      return `the box ${event.customId}`;
  }
}

export function handlers({
  store,
  home,
  log,
  refusedStranger,
  todo,
  traits,
  board,
  talk,
  selfCheck,
  walk,
  releasePress,
}: HandlerDeps): (event: DoorEvent) => Promise<void> {
  /** Why what was asked could not be done. */
  function why(error: unknown): string {
    if (error instanceof Refusal) return error.message;
    console.error(`A command or a press failed: ${(error as Error).message}`);
    return `That failed: ${(error as Error).message}`;
  }

  /** The words of `work`, or else why it could not be done. */
  function outcome(work: () => string): string {
    try {
      return work();
    } catch (error) {
      return why(error);
    }
  }

  // Answered in code's words, to the one who asked and nobody else, in as many messages as it takes.
  async function reply(respond: Respond, work: () => string): Promise<void> {
    await respond.defer({ ephemeral: true });
    await respond.followUp(outcome(work));
  }

  // A change is answered, and then the brief and the cards show it.
  async function write(respond: Respond, change: () => string): Promise<void> {
    try {
      await reply(respond, change);
    } finally {
      await board.refresh();
    }
  }

  /** The numbers Daniel wrote, as in `3, 5`. */
  function numbersIn(written: string): number[] {
    const words = written.split(/[,\s]+/).filter(Boolean);
    if (words.length === 0 || !words.every((word) => /^\d+$/.test(word))) {
      throw new Refusal("I can't read those numbers: use them like 3, 5.");
    }
    return words.map(Number);
  }

  function add(written: string): string {
    const items = written
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    if (items.length > AT_MOST) throw new Refusal(`At most ${AT_MOST} items at a time.`);
    if (items.length === 0) throw new Refusal("An item needs a text.");
    return receiptOf("Added", { changed: todo.add(items), skipped: [] });
  }

  function date(written: string, day: string): string {
    const [number, ...more] = numbersIn(written);
    if (number === undefined || more.length > 0) throw new Refusal("Give one number.");
    return receiptOf("Dated", todo.date(number, day));
  }

  const done = (numbers: number[]): string => receiptOf("Done", todo.done(numbers));
  const drop = (numbers: number[]): string => receiptOf("Dropped", todo.drop(numbers));
  const keep = (numbers: number[]): string => receiptOf("Kept", todo.keep(numbers));

  /** Answers, in one message, what changes nothing. */
  const tell = (respond: Respond, text: string): Promise<void> =>
    respond.ack(text, { ephemeral: true });

  function setZone(zone: string): string {
    if (!IANAZone.isValidZone(zone)) {
      throw new Refusal(`I don't know the zone ${zone}: use a name like Asia/Taipei.`);
    }
    home.save({ zone });
    return `Zone: ${zone}.`;
  }

  /** The switch stays made when the check fails: the harness switched from may be the broken one. */
  async function switched(harness: string): Promise<string> {
    // The settings' own check refuses a name that is no harness's.
    home.save({ harness: harness as Settings["harness"] });
    const made = `Harness: ${harness}`;
    const check = await selfCheck();
    if (!check) return `${made}\nBumbo stopped before the self-check ran.`;
    if (check.passed) return `${made}\n${check.line}`;
    return `${made}\n${check.line}\nThe switch to ${harness} stays made.`;
  }

  // Answered as `reply` does, once work that takes its time has ended.
  async function replyAfter(respond: Respond, work: () => Promise<string>): Promise<void> {
    await respond.defer({ ephemeral: true });
    await respond.followUp(await work().catch(why));
  }

  /** The walk's answer, then the code's check of it. */
  async function walked(): Promise<string> {
    const done = await walk();
    if (!done) return "Bumbo stopped before the walk ran.";
    return done.answer === undefined ? done.line : `${done.answer}\n\n${done.line}`;
  }

  function status(): string {
    const { harness, model } = home.settings;
    const queued = store.db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE state = 'queued'").get();
    return [
      `Release: ${releaseTag()}`,
      `Harness: ${harness}`,
      `Model: ${model[harness]}`,
      lastSelfCheck(store),
      `Queue: ${queued?.n}`,
    ].join("\n");
  }

  async function command({ name, subcommand, options, respond }: Command): Promise<void> {
    const option = (key: string) => String(options[key] ?? "");
    switch (`${name} ${subcommand}`) {
      case "todo add":
        return write(respond, () => add(option("text")));
      case "todo done":
        return write(respond, () => done(numbersIn(option("numbers"))));
      case "todo drop":
        return write(respond, () => drop(numbersIn(option("numbers"))));
      case "todo keep":
        return write(respond, () => keep(numbersIn(option("numbers"))));
      case "todo date":
        return write(respond, () => date(option("number"), option("day")));
      case "todo list":
        return reply(respond, () => {
          const danielUserId = home.settings.danielUserId ?? "";
          return listText(todo.read(), { danielUserId, traits });
        });
      case "zone set":
        return write(respond, () => setZone(option("zone")));
      case "bumbo status":
        return tell(respond, status());
      case "harness set":
        return replyAfter(respond, () => switched(option("name")));
      case "bumbo walk":
        return replyAfter(respond, walked);
    }
  }

  // A card that has had its answer, or whose day is over, may still have been shown with buttons.
  async function outOfDate(respond: Respond): Promise<void> {
    await respond.ack(OUT_OF_DATE, { ephemeral: true });
    await board.refresh();
  }

  /** Makes the change that answers a card, while the card still asks. */
  async function answerCard(
    respond: Respond,
    subject: CardSubject,
    change: () => string,
  ): Promise<void> {
    await write(respond, () => {
      // Looked at again where the change is made: another press may have answered it since.
      if (!board.isAsking(subject)) throw new Refusal(OUT_OF_DATE);
      return change();
    });
  }

  /** A press on a three-day card. */
  async function onCard(
    { respond }: Press,
    { action, subject }: Extract<ButtonId, { of: "card" }>,
  ): Promise<void> {
    if (!board.isAsking(subject)) return outOfDate(respond);
    if (action === "keep") return answerCard(respond, subject, () => keep([subject.number]));
    if (action === "drop") return answerCard(respond, subject, () => drop([subject.number]));
    return respond.openModal(cardDateBox(subject));
  }

  /** The box of a card's Date button. */
  async function onCardDate(respond: Respond, subject: CardSubject, day: string): Promise<void> {
    if (!board.isAsking(subject)) return outOfDate(respond);
    return answerCard(respond, subject, () => receiptOf("Dated", todo.date(subject.number, day)));
  }

  async function refuse(event: Interaction): Promise<void> {
    await event.respond.ack("Only Daniel can use Bumbo.", { ephemeral: true });
    // The id is left to the record: the guard could take one in the line for a card's number.
    await refusedStranger(attempted(event), event.userId);
  }

  // Answered first: the door waits 3 seconds, and the log posts to it.
  async function unknown(
    event: Exclude<Interaction, { kind: "command" }>,
    what: "button" | "menu" | "box",
  ): Promise<void> {
    await event.respond.ack(`I don't know that ${what}.`, { ephemeral: true });
    const { customId } = event;
    await log("unknown-id", `Did not know ${attempted(event)}.`, { customId });
  }

  async function handle(event: DoorEvent): Promise<void> {
    if (event.kind === "gap") return talk.gap();
    if (event.userId !== home.settings.danielUserId) {
      // What others say is not an attempt on anything.
      return event.kind === "message" ? undefined : refuse(event);
    }
    switch (event.kind) {
      case "message":
        return talk.message(event);
      case "command":
        return command(event);
      case "button": {
        const id = readButton(event.customId);
        if (!id) return unknown(event, "button");
        if (id.of === "card") return onCard(event, id);
        if (id.of === "release") return releasePress(event, id);
        return event.respond.openModal(id.action === "add" ? addBox(traits) : DATE_BOX);
      }
      case "select": {
        const id = readMenu(event.customId);
        if (!id) return unknown(event, "menu");
        const change = id.action === "done" ? done : drop;
        return write(event.respond, () => change(event.values.map(Number)));
      }
      case "modal": {
        const id = readBox(event.customId);
        if (!id) return unknown(event, "box");
        const { items = "", number = "", day = "" } = event.fields;
        if (id.of === "card-date") return onCardDate(event.respond, id.subject, day);
        return write(event.respond, () => (id.action === "add" ? add(items) : date(number, day)));
      }
    }
  }

  return async (event) => {
    // An event that could not be answered must not take the engine down with it.
    try {
      await handle(event);
    } catch (error) {
      console.error(`Could not answer a ${event.kind}: ${(error as Error).message}`);
    }
  };
}
