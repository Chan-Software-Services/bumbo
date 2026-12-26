// The one way a test reaches the real Discord, and the only code that reads the Bumbo test
// token (docs/adr/0008). It refuses unless four checks pass, and those ask Discord with GET
// requests alone. What it deletes, it deletes only for a run that passed them.
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  ApplicationCommandOptionType,
  ButtonStyle,
  ChannelType,
  ComponentType,
  DiscordAPIError,
  HTTPError,
  MessageFlags,
  MessageType,
  REST,
  Routes,
} from "discord.js";
import {
  CHANNEL_NAMES,
  type DiscordDoor,
  discordDoor,
  type Found,
} from "../../src/door/discord/discord.ts";
import type {
  Button,
  ChannelName,
  CommandSpec,
  Component,
  MessageRef,
} from "../../src/door/port.ts";
import type { Seen } from "../contract/door.ts";

/** Where Daniel saves the Bumbo test token for the build. */
const TOKEN_FILE = join(homedir(), ".config", "bumbo-test", "discord-token");

/** The start line an installed Bumbo posts in `#activity`, with its release's tag; a checkout's says `Bumbo dev (`. */
export const INSTALLED_START = /^Bumbo v\d/;

export interface LiveOptions {
  /** The token file, for a test's temporary one. */
  tokenFile?: string;
  /** Discord's REST address, for a test's stand-in. */
  rest?: string;
  /** Takes each line that names a thread the clean-up spared, in place of the console. */
  say?(line: string): void;
}

export interface LiveDoor {
  /** Not yet connected. */
  door: DiscordDoor;
  /** The bot's own user id: a user the server knows, whom a made-up text may name. */
  botId: string;
  /** A message as Discord holds it now. */
  seen(ref: MessageRef): Promise<Seen>;
  /** Deletes a message of the bot's, as someone in the server would. */
  remove(ref: MessageRef): Promise<void>;
  /** The server's slash commands as Discord holds them now. */
  commands(): Promise<CommandSpec[]>;
  /**
   * Ends the run: closes the door, checks once more that no installed Bumbo has started, and
   * only then takes away what the run left. It throws when anything would not go.
   */
  close(): Promise<void>;
}

/** How many messages Discord lists at once, at most. */
const PAGE = 100;

/** A message as Discord lists it, as far as a live run reads it. */
interface Listed {
  id: string;
  type: MessageType;
  author: { id: string };
  content: string;
  timestamp: string;
  flags?: number;
  mentions: { id: string }[];
  components?: { components: Shown[] }[];
}

/** A select or a button as Discord shows it. */
interface Shown {
  type: ComponentType;
  custom_id: string;
  label: string;
  style: ButtonStyle;
  placeholder: string;
  max_values: number;
  options: { value: string; label: string }[];
}

interface Thread {
  id: string;
  name: string;
  parent_id: string;
  owner_id: string;
  thread_metadata: { archive_timestamp: string };
}

/** A command, a subcommand or an option as Discord holds it. */
interface Registered {
  type: ApplicationCommandOptionType;
  name: string;
  description: string;
  required?: boolean;
  choices?: { value: string }[];
  options?: Registered[];
}

/** The bot and where it is, as the checks found them. */
interface Place extends Found {
  discord: REST;
  botId: string;
}

// Check 1: the file is there, is its owner's alone and holds something.
function readToken(file: string): string {
  const refuse = (why: string) =>
    new Error(
      `No Bumbo test token at ~/.config/bumbo-test/discord-token (${why}). Before the install, ask the coordinator; after it, there is none.`,
    );
  const stat = statSync(file, { throwIfNoEntry: false });
  if (!stat) throw refuse("missing");
  const mode = stat.mode & 0o777;
  if (mode !== 0o600) throw refuse(`mode ${mode.toString(8)}`);
  const token = readFileSync(file, "utf8").trim();
  if (!token) throw refuse("empty");
  return token;
}

const statusOf = (error: unknown): number | undefined =>
  error instanceof DiscordAPIError || error instanceof HTTPError ? error.status : undefined;

function whyFailed(error: unknown): string {
  const status = statusOf(error);
  return status ? `Discord answered ${status}` : "Discord gave no answer";
}

// Whatever goes wrong while asking refuses the run, with the step it stopped at. A 401 is
// Discord saying, at any step, that the token is no longer the bot's.
async function ask<T>(doing: string, request: Promise<unknown>): Promise<T> {
  try {
    return (await request) as T;
  } catch (error) {
    if (statusOf(error) === 401) {
      throw new Error(
        "The Bumbo test token no longer works: it was reset. After the install that is meant (docs/adr/0008); before it, ask the coordinator.",
      );
    }
    throw new Error(`The live run stopped while ${doing}: ${whyFailed(error)}.`);
  }
}

// Check 3: one server, with the four channels. None is ever made.
async function findPlace(discord: REST): Promise<Found> {
  const guilds = await ask<{ id: string }[]>(
    "finding its server",
    discord.get(Routes.userGuilds()),
  );
  const [guild] = guilds;
  if (!guild)
    throw new Error("The Bumbo test bot is in no server: a live run needs it in Bumbo's.");
  if (guilds.length > 1) {
    throw new Error(
      `The Bumbo test bot is in ${guilds.length} servers: a live run needs it in Bumbo's alone.`,
    );
  }
  const listed = await ask<{ id: string; name: string; type: ChannelType }[]>(
    "finding its channels",
    discord.get(Routes.guildChannels(guild.id)),
  );
  const found = Object.entries(CHANNEL_NAMES).map(([key, name]) => {
    const channel = listed.find(
      (each) => each.type === ChannelType.GuildText && each.name === name,
    );
    if (!channel) {
      throw new Error(
        `The Bumbo server has no #${name} channel: a live run needs #brief, #needs-you, #chat and #activity.`,
      );
    }
    return [key, channel.id];
  });
  return { guildId: guild.id, channels: Object.fromEntries(found) as Record<ChannelName, string> };
}

// A channel's or thread's messages back to its beginning, newest first. The checks and the
// clean-up page for themselves and borrow none of the adapter's reading, so a fault in the
// adapter cannot hide what a run left.
async function everyMessage(discord: REST, channelId: string, doing: string): Promise<Listed[]> {
  const all: Listed[] = [];
  let before: string | undefined;
  for (;;) {
    const query = new URLSearchParams({ limit: `${PAGE}`, ...(before && { before }) });
    const page = await ask<Listed[]>(
      doing,
      discord.get(Routes.channelMessages(channelId), { query }),
    );
    all.push(...page);
    before = page.at(-1)?.id;
    if (page.length < PAGE) return all;
  }
}

// Check 4: no installed Bumbo has ever started. One posts its start line in `#activity` at every
// start and never deletes it, so one such line of the bot's means everything else there is real.
async function refuseInstalled({ discord, botId, channels }: Place): Promise<void> {
  const posted = await everyMessage(discord, channels.activity, "reading #activity");
  const start = posted.find(
    ({ author, content }) => author.id === botId && INSTALLED_START.test(content),
  );
  if (!start) return;
  const tag = /^Bumbo (\S+)/.exec(start.content)?.[1];
  const date = new Date(start.timestamp).toISOString().slice(0, 10);
  throw new Error(
    `Bumbo is installed (it started as ${tag} on ${date}): live tests run only before the install (docs/adr/0008).`,
  );
}

// The bot's own threads in the four channels, the archived ones too.
async function ownThreads({ discord, botId, guildId, channels }: Place): Promise<Thread[]> {
  const doing = "finding its threads";
  const active = await ask<{ threads: Thread[] }>(
    doing,
    discord.get(Routes.guildActiveThreads(guildId)),
  );
  const found = [...active.threads];
  for (const channelId of Object.values(channels)) {
    let before: string | undefined;
    for (;;) {
      const page = await ask<{ threads: Thread[]; has_more: boolean }>(
        doing,
        discord.get(Routes.channelThreads(channelId, "public"), {
          query: new URLSearchParams(before ? { before } : {}),
        }),
      );
      found.push(...page.threads);
      before = page.threads.at(-1)?.thread_metadata.archive_timestamp;
      if (!page.has_more || !before) break;
    }
  }
  const here = new Set(Object.values(channels));
  return found.filter((thread) => thread.owner_id === botId && here.has(thread.parent_id));
}

// Takes away what a run of the bot's left in the four channels: its threads, then its messages,
// then its slash commands. Nothing of anyone else's is touched: a thread is read just before its
// delete, and one that holds someone else's message stays as it is, and is named. Whatever would
// not go is named once the rest is gone, and fails the run.
async function cleanUp(
  place: Place,
  applicationId: string,
  say: (line: string) => void,
): Promise<void> {
  const { discord, botId, guildId, channels } = place;
  const names = new Map(
    Object.entries(channels).map(([key, id]) => [id, CHANNEL_NAMES[key as ChannelName]]),
  );
  const stuck: string[] = [];
  const takeAway = async (what: string, request: Promise<unknown>) => {
    try {
      await request;
    } catch (error) {
      stuck.push(`- ${what} (${whyFailed(error)})`);
    }
  };

  for (const thread of await ownThreads(place)) {
    const named = `the thread ${JSON.stringify(thread.name)} in #${names.get(thread.parent_id)}`;
    const held = await everyMessage(discord, thread.id, "reading its threads");
    // A thread's first message stands for the one it was started on, and is no reply.
    const replies = held.filter(({ type }) => type !== MessageType.ThreadStarterMessage);
    if (replies.some(({ author }) => author.id !== botId)) {
      say(`Spared ${named}: it holds someone else's message.`);
    } else {
      await takeAway(named, discord.delete(Routes.channel(thread.id)));
    }
  }
  for (const [channelId, name] of names) {
    const held = await everyMessage(discord, channelId, `reading #${name}`);
    for (const { id, author, content } of held) {
      if (author.id !== botId) continue;
      const named = `the message ${JSON.stringify(content)} in #${name}`;
      await takeAway(named, discord.delete(Routes.channelMessage(channelId, id)));
    }
  }
  await takeAway(
    "the slash commands",
    discord.put(Routes.applicationGuildCommands(applicationId, guildId), { body: [] }),
  );
  if (stuck.length > 0) throw new Error(`The clean-up could not take away:\n${stuck.join("\n")}`);
}

const BUTTON_STYLES: Partial<Record<ButtonStyle, Button["style"]>> = {
  [ButtonStyle.Primary]: "primary",
  [ButtonStyle.Secondary]: "secondary",
  [ButtonStyle.Success]: "success",
  [ButtonStyle.Danger]: "danger",
};

// A select or a button as the port names it, from what Discord shows.
function component(shown: Shown): Component {
  if (shown.type === ComponentType.StringSelect) {
    return {
      kind: "select",
      customId: shown.custom_id,
      placeholder: shown.placeholder,
      ...(shown.max_values > 1 && { multiple: true }),
      options: shown.options.map(({ value, label }) => ({ value, label })),
    };
  }
  const style = BUTTON_STYLES[shown.style];
  if (shown.type !== ComponentType.Button || !style) {
    throw new Error(`Discord shows a component the door has no name for: type ${shown.type}.`);
  }
  return { kind: "button", customId: shown.custom_id, label: shown.label, style };
}

// A command as the port names it, from what Discord holds: it leaves out what is empty or false.
const command = ({ name, description, options = [] }: Registered): CommandSpec => ({
  name,
  description,
  subcommands: options.map((subcommand) => ({
    name: subcommand.name,
    description: subcommand.description,
    options: (subcommand.options ?? []).map((option) => ({
      name: option.name,
      description: option.description,
      type: option.type === ApplicationCommandOptionType.Integer ? "integer" : "string",
      required: option.required ?? false,
      ...(option.choices && { choices: option.choices.map(({ value }) => value) }),
    })),
  })),
});

/**
 * Opens the way to Bumbo's real server, for the two runs docs/adr/0008 allows. It throws with
 * the line to print unless every check passes, and until then it has sent GET requests alone.
 * Then it takes away what a crashed run left, and hands back a door that is not yet connected.
 */
export async function openLiveDoor(options: LiveOptions = {}): Promise<LiveDoor> {
  const say = options.say ?? ((line: string) => console.log(line));
  const token = readToken(options.tokenFile ?? TOKEN_FILE);
  const discord = new REST(options.rest ? { api: options.rest } : {}).setToken(token);
  // Check 2: Discord takes the token.
  const bot = await ask<{ id: string }>("checking its token", discord.get(Routes.user()));
  const place: Place = { discord, botId: bot.id, ...(await findPlace(discord)) };
  await refuseInstalled(place);
  const application = await ask<{ id: string }>(
    "finding its application",
    discord.get(Routes.currentApplication()),
  );
  await cleanUp(place, application.id, say);

  const adapter = discordDoor({
    token,
    settings: place,
    save() {},
    ...(options.rest && { rest: options.rest }),
  });
  // What the door is still sending: a run cut short by a signal may be in the middle of a call,
  // and what that call leaves must be there before the clean-up looks for it.
  const sending = new Set<Promise<void>>();
  function sent<Result>(call: Promise<Result>): Promise<Result> {
    const settled = call
      .then(
        () => {},
        () => {},
      )
      .finally(() => sending.delete(settled));
    sending.add(settled);
    return call;
  }
  let closing: Promise<void> | undefined;
  const door: DiscordDoor = {
    ...adapter,
    // A run cut short by a signal before it connected must not connect while the clean-up runs.
    async connect(onEvent) {
      if (closing) throw new Error("The live door is closed, so it does not connect.");
      await adapter.connect(onEvent);
    },
    post: (channel, message) => sent(adapter.post(channel, message)),
    startThread: (ref, name) => sent(adapter.startThread(ref, name)),
    reply: (threadId, message) => sent(adapter.reply(threadId, message)),
    registerCommands: (commands) => sent(adapter.registerCommands(commands)),
  };
  return {
    door,
    botId: bot.id,
    async seen({ channelId, messageId }) {
      const message = await ask<Listed>(
        "reading a message",
        discord.get(Routes.channelMessage(channelId, messageId)),
      );
      return {
        text: message.content,
        suppressEmbeds: ((message.flags ?? 0) & MessageFlags.SuppressEmbeds) !== 0,
        mentions: message.mentions.map(({ id }) => id),
        components: (message.components ?? []).flatMap((row) => row.components.map(component)),
      };
    },
    async remove({ channelId, messageId }) {
      await ask("deleting a message", discord.delete(Routes.channelMessage(channelId, messageId)));
    },
    async commands() {
      const held = await ask<Registered[]>(
        "reading its commands",
        discord.get(Routes.applicationGuildCommands(application.id, place.guildId)),
      );
      return held.map(command);
    },
    // Asked twice, as by a signal and by the run it cut short, it still cleans up once.
    close() {
      closing ??= (async () => {
        // From here the door takes no new call, so what it is sending can only run out.
        await adapter.close();
        await Promise.all(sending);
        await refuseInstalled(place);
        await cleanUp(place, application.id, say);
      })();
      return closing;
    },
  };
}

const told = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * A plain script's whole live run: opens the door, hands it to `run`, and cleans up when `run`
 * ends, throws, or is cut short by SIGINT or SIGTERM. Whatever fails is printed, and then the
 * script exits 1: a refused run with its line, and before anything but GET requests.
 */
export async function liveRun(
  run: (live: LiveDoor) => Promise<void>,
  options: LiveOptions = {},
): Promise<void> {
  const failed = (error: unknown) => {
    console.error(told(error));
    process.exitCode = 1;
  };
  let live: LiveDoor;
  try {
    live = await openLiveDoor(options);
  } catch (error) {
    return failed(error);
  }
  // A second signal finds the clean-up under way, and waits for it like the first.
  const cut = () =>
    void live
      .close()
      .catch(failed)
      .finally(() => process.exit(1));
  process.on("SIGINT", cut);
  process.on("SIGTERM", cut);
  try {
    await run(live);
  } catch (error) {
    failed(error);
  }
  await live.close().catch(failed);
  process.off("SIGINT", cut);
  process.off("SIGTERM", cut);
}
