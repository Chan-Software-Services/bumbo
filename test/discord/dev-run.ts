// The dev run: a whole Bumbo (the engine, the OpenCode adapter on the scripted model, a temporary
// home with a made-up list) on the real Discord door, in Bumbo's real server, before the install
// (docs/adr/0008). `node test/discord/dev-run.ts`, started some five minutes before any hour: it
// takes a midnight to see the day end, and prints what it posted, as Discord holds it, before its
// clean-up deletes it.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { DateTime } from "luxon";
import { fetchOpencode, opencodePin } from "../../scripts/fetch-opencode.ts";
import { CHANNEL_NAMES, type Raisable } from "../../src/door/discord/discord.ts";
import { DISCORD } from "../../src/door/discord/kind.ts";
import type { ChannelName, Door, Message, MessageRef } from "../../src/door/port.ts";
import { startBumbo } from "../../src/engine/bumbo.ts";
import { type Clock, systemClock } from "../../src/engine/clock.ts";
import { type OpencodePaths, opencodeHarness } from "../../src/harness/opencode/opencode.ts";
import { createHome, openHome } from "../../src/home/home.ts";
import type { ServiceController } from "../../src/host/port.ts";
import { addDays, dayIn, timeIn, weekdayDay } from "../../src/todo/dates.ts";
import { openTodo } from "../../src/todo/todo.ts";
import type { Seen } from "../contract/door.ts";
import type { ScriptedTurn } from "../contract/harness.ts";
import { scriptedOpencodeIn } from "../support/scripted-opencode.ts";
import { type LiveDoor, liveRun } from "./live.ts";

/**
 * Who the run's settings call Daniel: nobody. So the engine pings nobody, ignores whatever anybody
 * writes in the server, and refuses whatever anybody presses there.
 */
export const MADE_UP_DANIEL = "100000000000000001";

const NOTICE = "[test] Bumbo dev run: made-up items, deleted when it ends.";

const LIST = `# Today

## Open

1. Water the fern
2. Return the library books
3. Oil the gate

## Done
`;

const MINUTE = 60_000;
/** The least the run needs before its midnight: the brief comes two minutes in. */
const BEFORE_MIDNIGHT = 4 * MINUTE;
/** How long after its midnight the day end may take: a sweep comes every minute. */
const AFTER_MIDNIGHT = 3 * MINUTE;

/** An event of Daniel's that only a press or a command can be, as a door raises it. */
type Asked = Exclude<Raisable, { kind: "message" }>;
/** The same, before the run says it is Daniel's. */
type Unsigned<E = Asked> = E extends unknown ? Omit<E, "userId"> : never;

/** The server the run happens in, where nobody is there to write or press as Daniel. */
export interface Server {
  /** Not yet connected. */
  door: Door;
  /** Daniel pressing, picking or running a command: what the answer to it was. */
  raise(event: Asked): Promise<{ uses: { name: string; args: unknown[] }[] }>;
  /**
   * Daniel writing `text` in `#chat`, answered by the time it resolves. A server that needs a
   * message of its own to open a thread on has `door` post the text first.
   */
  chat(text: string, door: Door): Promise<void>;
  /** A message as the server holds it now. */
  seen(ref: MessageRef): Promise<Seen>;
}

/** What the run stands on, on the machine it runs on. */
export interface Bench {
  /** An empty directory, for the home and all the engine keeps beside one. */
  root: string;
  clock: Clock;
  /** Lets this much of the clock's time pass. */
  pass(ms: number): Promise<void>;
  /** The real OpenCode on the scripted model. */
  opencode: { paths: OpencodePaths; script(...turns: ScriptedTurn[]): void };
  /** Takes each line the run prints. */
  say(line: string): void;
}

/** Bumbo's real server, where the bot stands in for Daniel's writing. */
export function liveServer(live: LiveDoor): Server {
  return {
    door: live.door,
    raise: (event) => live.door.raise(event),
    async chat(text, door) {
      const ref = await door.post("chat", {
        text,
        suppressEmbeds: true,
        allowedMentions: { users: [] },
      });
      await live.door.raise({
        kind: "message",
        userId: MADE_UP_DANIEL,
        ref,
        at: new Date(),
        text,
        topLevel: true,
      });
    },
    seen: (ref) => live.seen(ref),
  };
}

/** The zone whose next midnight is the soonest that leaves the run its time before it. */
function zoneBeforeMidnight(now: Date): { zone: string; midnight: Date } {
  let soonest: { zone: string; midnight: Date } | undefined;
  for (const zone of Intl.supportedValuesOf("timeZone")) {
    const local = DateTime.fromJSDate(now, { zone });
    if (!local.isValid) continue;
    const midnight = local.plus({ days: 1 }).startOf("day").toJSDate();
    if (midnight.getTime() - now.getTime() < BEFORE_MIDNIGHT) continue;
    if (!soonest || midnight < soonest.midnight) soonest = { zone, midnight };
  }
  if (!soonest) throw new Error("No time zone has a midnight ahead.");
  return soonest;
}

/** The service manager, for an engine that is no service: it has nothing, and starts nothing. */
const noService: ServiceController = {
  active: async () => false,
  start: async () => {},
  stop: async () => {},
  restart: async () => {},
  kill: async () => {},
  unitLoaded: async () => false,
  startUnit: async () => {},
  ended: async () => {},
};

/**
 * A door that keeps where each message went, and tells of the run in `#activity` as soon as it
 * is connected, before the engine posts anything.
 */
function recording(door: Door) {
  const places = new Map<string, string>();
  const threads = new Map<string, string>();
  const unread: { place: string; how: string; ref?: MessageRef }[] = [];
  const posted: Record<ChannelName, string[]> = { brief: [], needsYou: [], chat: [], activity: [] };
  const kept = (ref: MessageRef, place: string): MessageRef => {
    places.set(ref.messageId, place);
    unread.push({ place, how: "posted", ref });
    return ref;
  };
  const post = async (channel: ChannelName, message: Message): Promise<MessageRef> => {
    const ref = await door.post(channel, message);
    posted[channel].push(message.text);
    return kept(ref, `#${CHANNEL_NAMES[channel]}`);
  };
  const recorded: Door = {
    ...door,
    async connect(onEvent) {
      await door.connect(onEvent);
      await post("activity", {
        text: NOTICE,
        suppressEmbeds: true,
        allowedMentions: { users: [] },
      });
    },
    post,
    async startThread(ref, name) {
      const threadId = await door.startThread(ref, name);
      // A message this door did not post is one somebody wrote, which the engine hears in `#chat`
      // alone.
      const on = places.get(ref.messageId) ?? `#${CHANNEL_NAMES.chat}`;
      const place = `the thread ${JSON.stringify(name)} in ${on}`;
      threads.set(threadId, place);
      unread.push({ place, how: "opened" });
      return threadId;
    },
    reply: async (threadId, message) =>
      kept(await door.reply(threadId, message), threads.get(threadId) ?? "a thread"),
    async edit(ref, message) {
      await door.edit(ref, message);
      unread.push({ place: places.get(ref.messageId) ?? "a message", how: "edited", ref });
    },
  };
  return {
    door: recorded,
    /** The texts the engine has posted in a channel. */
    posted,
    /** What was sent since the last call, and where: a thread's opening has no message to read. */
    sent: () => unread.splice(0),
  };
}

/**
 * The run: the start, the self-check, the brief, a Mark done, a chat message that adds an item,
 * `/todo list`, `/bumbo walk` and the day end. It throws when the self-check or the walk did not pass,
 * or when the brief or the day end did not come in time.
 */
export async function devRun(server: Server, bench: Bench): Promise<void> {
  const { clock, opencode, say } = bench;
  const { door, posted, sent } = recording(server.door);

  /** Prints each message sent since the last call, as the server holds it now: no id of anyone's. */
  async function show(): Promise<void> {
    for (const { place, how, ref } of sent()) {
      say("");
      if (!ref) {
        say(`${place}, ${how}.`);
        continue;
      }
      const { text, components, suppressEmbeds, mentions } = await server.seen(ref);
      say(`${place}, ${how}:`);
      say(text);
      if (components.length > 0) say(`components: ${JSON.stringify(components)}`);
      say(`(embeds ${suppressEmbeds ? "suppressed" : "shown"}, pings ${mentions.length})`);
    }
  }

  /** Daniel pressing or running `what`: prints the answer its `respond` was used for. */
  async function ask(what: string, event: Unsigned): Promise<string> {
    const { uses } = await server.raise({ ...event, userId: MADE_UP_DANIEL } as Asked);
    say("");
    say(`Daniel (raised): ${what}. Answered with:`);
    const answers = uses.map(
      ({ name, args }) => `${name}(${args.map((arg) => JSON.stringify(arg)).join(", ")})`,
    );
    for (const answer of answers) say(`  ${answer}`);
    await show();
    return answers.join("\n");
  }

  async function waitFor(what: string, until: Date, there: () => boolean): Promise<void> {
    while (!there()) {
      if (clock.now() > until) throw new Error(`${what} did not come in time.`);
      await bench.pass(5000);
    }
    await show();
  }

  const started = clock.now();
  const { zone, midnight } = zoneBeforeMidnight(started);
  const briefTime = timeIn(zone, new Date(started.getTime() + 2 * MINUTE));
  const today = dayIn(zone, started);
  const minutes = Math.ceil((midnight.getTime() - started.getTime()) / MINUTE);
  say(`The zone is ${zone}: the brief is due at ${briefTime}, midnight in ${minutes} minutes.`);

  const homeDir = join(bench.root, "home");
  createHome(homeDir, {
    soul: "You are Bumbo, a made-up voice.\n",
    settings: {
      danielUserId: MADE_UP_DANIEL,
      zone,
      briefTime,
      harness: "opencode",
      model: { opencode: "scripted/model" },
    },
  });
  openTodo(openHome(homeDir, DISCORD.checkIds), () => clock.now()).import(LIST);

  // The self-check's two turns: the harness answers, and its probe finds nothing to read.
  opencode.script({ reply: "OK" }, { reply: "NONE" });
  const bumbo = await startBumbo({
    homeDir,
    checkIds: DISCORD.checkIds,
    door: () => door,
    harnessFactory: opencodeHarness(opencode.paths),
    // All of it this run's own, as the daily prune deletes from the sessions for good.
    sessions: { claudeCode: join(bench.root, "sessions"), opencode: opencode.paths.databases },
    state: join(bench.root, "state"),
    // No release to update from, nothing published to update to, and no service manager to do it.
    current: join(bench.root, "current"),
    // Never a `v` tag: a start line with one tells every later live run that Bumbo is installed.
    release: { tag: "dev", commit: "0000000" },
    service: noService,
    github: () => ({
      latest: async () => undefined,
      commitOf: async () => undefined,
      files: async () => new Map(),
    }),
    host: { installFiles: [], fault: () => undefined },
    clock,
  });
  try {
    const check = await bumbo.checked;
    await show();
    if (!check?.passed) throw new Error(`The self-check did not pass: ${check?.line}`);

    await waitFor("The brief", midnight, () => posted.brief.length > 0);

    await ask("Mark done, item 2", { kind: "select", customId: "brief:done", values: ["2"] });

    opencode.script({
      calls: [{ tool: "todo_add", args: { texts: ["Buy birdseed"] } }],
      reply: "Birdseed is on the list.",
    });
    say("");
    say("Daniel (raised), in #chat: add birdseed to my list");
    await server.chat("add birdseed to my list", door);
    await show();

    await ask("/todo list", { kind: "command", name: "todo", subcommand: "list", options: {} });

    // Items 1, 3 and 4 are open by now, which is what the scripted answer's line has to hold.
    opencode.script({
      calls: [{ tool: "home_index", args: {} }],
      reply: "Water the fern has waited longest: do it next.\nOpen: 3. Oldest: #1.",
    });
    const walk = await ask("/bumbo walk", {
      kind: "command",
      name: "bumbo",
      subcommand: "walk",
      options: {},
    });
    if (!walk.includes("Walk passed")) throw new Error("The walk did not pass.");

    const dayEnd = `Ran the day end for ${weekdayDay(addDays(today, 1))}.`;
    await waitFor("The day end", new Date(midnight.getTime() + AFTER_MIDNIGHT), () =>
      posted.activity.includes(dayEnd),
    );
  } finally {
    await bumbo.close();
    await show();
  }
}

// `node test/discord/dev-run.ts`: the one way the run reaches the real server.
if (import.meta.main) {
  // Found before the run points this process, and so OpenCode, away from the running user's home.
  const pin = opencodePin();
  const binary = await fetchOpencode(
    pin,
    join(homedir(), ".cache", "bumbo", `opencode-${pin.tag}`),
  );
  await liveRun(async (live) => {
    const root = mkdtempSync(join(tmpdir(), "bumbo-dev-run-"));
    process.on("exit", () => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, "bench"));
    const opencode = await scriptedOpencodeIn(join(root, "opencode"), binary, (name, value) => {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    });
    try {
      await devRun(liveServer(live), {
        root: join(root, "bench"),
        clock: systemClock(),
        pass: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        opencode,
        say: (line) => console.log(line),
      });
    } finally {
      await opencode.close();
    }
  });
}
