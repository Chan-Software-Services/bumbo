// The Discord door: discord.js holds the gateway connection and reads what arrives on it, and
// what Bumbo sends goes to Discord's REST API. wire.ts spells the port's messages, forms and
// commands, and the door spells its other answers itself.
import {
  ApplicationCommandOptionType,
  ChannelType,
  Client,
  ComponentType,
  DiscordAPIError,
  Events,
  GatewayIntentBits,
  type Guild,
  type Message as Heard,
  type Interaction,
  InteractionResponseType,
  MessageFlags,
  MessageType,
  RESTJSONErrorCodes,
  Routes,
  SnowflakeUtil,
  ThreadAutoArchiveDuration,
} from "discord.js";
import type { Settings } from "../../home/settings.ts";
import {
  type ChannelName,
  type Door,
  type DoorEvent,
  type Message,
  MessageGone,
  type MessageRef,
  type ModalRespond,
  type OwnPost,
  type Written,
} from "../port.ts";
import { TRAITS } from "./traits.ts";
import { commandBody, messageBody, modalBody, pings } from "./wire.ts";

/** The four channels as Bumbo's server names them. */
export const CHANNEL_NAMES: Record<ChannelName, string> = {
  brief: "brief",
  needsYou: "needs-you",
  chat: "chat",
  activity: "activity",
};

/** The server and the channels a first start found. */
export interface Found {
  guildId: string;
  channels: Record<ChannelName, string>;
}

export interface DiscordDoorOptions {
  token: string;
  /** What an earlier start found, if any did. */
  settings: Pick<Settings, "guildId" | "channels">;
  /** Keeps what this start found, for the next. */
  save(found: Found): void;
  /** Discord's REST address, for a test's stand-in. */
  rest?: string;
}

type Unanswered<E> = E extends unknown ? Omit<E, "respond"> : never;

/** An event to raise: a message or a gap whole, anything else without its `respond`, which the door makes. */
export type Raisable =
  | Extract<DoorEvent, { kind: "message" | "gap" }>
  | Unanswered<Extract<DoorEvent, { respond: unknown }>>;

/** One use of a raised event's `respond`. */
export interface Use {
  name: keyof ModalRespond;
  args: unknown[];
}

export interface DiscordDoor extends Door {
  /**
   * Feeds an event to the listener as if Discord had sent it, for a run in which nobody can
   * press anything. Its answers go to the `uses` it returns and never to Discord.
   */
  raise(event: Raisable): Promise<{ uses: Use[] }>;
}

interface Connected extends Found {
  client: Client<true>;
  onEvent(event: DoorEvent): Promise<void>;
}

function recording(uses: Use[]): ModalRespond {
  const use =
    (name: Use["name"]) =>
    async (...args: unknown[]) =>
      void uses.push({ name, args });
  return {
    ack: use("ack"),
    defer: use("defer"),
    followUp: use("followUp"),
    openModal: use("openModal"),
  };
}

function onlyGuild(client: Client<true>): Guild {
  const guilds = [...client.guilds.cache.values()];
  const [guild] = guilds;
  if (!guild) {
    throw new Error(
      "The bot is in no server: invite it to Bumbo's with the link `bumbo invite-url` prints.",
    );
  }
  if (guilds.length > 1) {
    throw new Error(
      `The bot is in ${guilds.length} servers, and Bumbo serves one alone: take it out of every other.`,
    );
  }
  return guild;
}

function findChannels(guild: Guild): Record<ChannelName, string> {
  const found = Object.entries(CHANNEL_NAMES).map(([key, name]) => {
    const channel = guild.channels.cache.find(
      (each) => each.type === ChannelType.GuildText && each.name === name,
    );
    if (!channel) throw new Error(`The server has no #${name} channel.`);
    return [key, channel.id];
  });
  return Object.fromEntries(found);
}

// The port gives an answer no flags of its own, so every one goes without previews or pings.
function answering({ client, id, token, applicationId }: Interaction): ModalRespond {
  let hidden = false;
  let followedUp = false;
  const callback = (type: InteractionResponseType, data: object) =>
    client.rest.post(Routes.interactionCallback(id, token), { auth: false, body: { type, data } });
  const said = (text: string, ephemeral: boolean) => ({
    content: text,
    flags: MessageFlags.SuppressEmbeds | (ephemeral ? MessageFlags.Ephemeral : 0),
    allowed_mentions: pings(),
  });
  return {
    async ack(text, { ephemeral }) {
      await callback(InteractionResponseType.ChannelMessageWithSource, said(text, ephemeral));
    },
    async defer({ ephemeral }) {
      hidden = ephemeral;
      await callback(InteractionResponseType.DeferredChannelMessageWithSource, {
        flags: ephemeral ? MessageFlags.Ephemeral : 0,
      });
    },
    // The first follow-up takes the place of the deferred reply, which is hidden or not as the
    // `defer` said; a later one is a message of its own, and says so again.
    async followUp(text) {
      if (followedUp) {
        const body = said(text, hidden);
        await client.rest.post(Routes.webhook(applicationId, token), { auth: false, body });
      } else {
        followedUp = true;
        await client.rest.patch(Routes.webhookMessage(applicationId, token, "@original"), {
          auth: false,
          body: said(text, false),
        });
      }
    },
    async openModal(modal) {
      await callback(InteractionResponseType.Modal, modalBody(modal));
    },
  };
}

// What someone did, as the port names it; anything Bumbo has no event for is let go.
function heard(interaction: Interaction): DoorEvent | undefined {
  const userId = interaction.user.id;
  if (interaction.isChatInputCommand()) {
    const [first] = interaction.options.data;
    const subcommand = first?.type === ApplicationCommandOptionType.Subcommand ? first : undefined;
    const options = (subcommand?.options ?? interaction.options.data).flatMap(({ name, value }) =>
      typeof value === "string" || typeof value === "number" ? [[name, value] as const] : [],
    );
    return {
      kind: "command",
      userId,
      name: interaction.commandName,
      subcommand: subcommand?.name ?? "",
      options: Object.fromEntries(options),
      respond: answering(interaction),
    };
  }
  if (interaction.isStringSelectMenu()) {
    return {
      kind: "select",
      userId,
      customId: interaction.customId,
      values: interaction.values,
      respond: answering(interaction),
    };
  }
  if (interaction.isButton()) {
    return {
      kind: "button",
      userId,
      customId: interaction.customId,
      respond: answering(interaction),
    };
  }
  if (interaction.isModalSubmit()) {
    const fields = [...interaction.fields.fields.values()].flatMap((field) =>
      field.type === ComponentType.TextInput ? [[field.customId, field.value] as const] : [],
    );
    return {
      kind: "modal",
      userId,
      customId: interaction.customId,
      fields: Object.fromEntries(fields),
      respond: answering(interaction),
    };
  }
  return undefined;
}

/** When Discord made what has this id: the id itself tells it. */
const timeOf = (id: string): Date => new Date(SnowflakeUtil.timestampFrom(id));

/** Whether someone wrote it: Discord keeps its notes of a thread started or a message pinned beside it. */
const isWriting = (type: MessageType): boolean =>
  type === MessageType.Default || type === MessageType.Reply;

// What someone wrote, when it is in `#chat` itself or in a thread on one of the four channels.
// The bot hears its own posts too, and those are not anyone writing to Bumbo.
function heardMessage(
  message: Heard,
  channels: Record<ChannelName, string>,
): DoorEvent | undefined {
  if (message.author.id === message.client.user.id) return undefined;
  if (!isWriting(message.type)) return undefined;
  const { channel } = message;
  const topLevel = !channel.isThread();
  const here = topLevel ? channel.id === channels.chat : isOneOf(channels, channel.parentId);
  if (!here) return undefined;
  return {
    kind: "message",
    userId: message.author.id,
    ref: { channelId: channel.id, messageId: message.id },
    at: timeOf(message.id),
    text: message.content,
    topLevel,
  };
}

const isOneOf = (channels: Record<ChannelName, string>, id: string | null) =>
  id !== null && Object.values(channels).includes(id);

/** Discord's codes for a message that is not there, and for the channel it was in. */
const GONE: unknown[] = [RESTJSONErrorCodes.UnknownMessage, RESTJSONErrorCodes.UnknownChannel];

/** Discord's code for a message that has a thread already. */
const THREAD_THERE = RESTJSONErrorCodes.ThreadAlreadyCreatedForMessage;

const isGone = (error: unknown): error is DiscordAPIError =>
  error instanceof DiscordAPIError && GONE.includes(error.code);

/** How many messages, or archived threads, Discord lists at once, at most. */
const PAGE = 100;

/** A message as Discord lists it, as far as the door reads it. */
interface Listed {
  id: string;
  type: MessageType;
  author: { id: string };
  content: string;
  edited_timestamp: string | null;
  thread?: { id: string };
}

/** A thread as Discord lists it, as far as the door reads it. */
interface ListedThread {
  id: string;
  parent_id?: string | null;
  owner_id?: string;
  last_message_id?: string | null;
  thread_metadata?: { archive_timestamp: string };
}

export function discordDoor(options: DiscordDoorOptions): DiscordDoor {
  let connected: Connected | undefined;
  // The start under way: a `close` marks it closed, so that it fails once its login or Discord's
  // ready settles. The close does not wait for that, so such a start may still be trying after it.
  let starting: { closed: boolean } | undefined;

  function now(): Connected {
    if (!connected) throw new Error("The Discord door is not connected.");
    return connected;
  }

  // The channels an earlier start saved hold while the bot is still in that server.
  function place(client: Client<true>): Found {
    const guild = onlyGuild(client);
    const { guildId, channels } = options.settings;
    const { brief, needsYou, chat, activity } = channels;
    if (guildId === guild.id && brief && needsYou && chat && activity) {
      return { guildId, channels: { brief, needsYou, chat, activity } };
    }
    const found = { guildId: guild.id, channels: findChannels(guild) };
    options.save(found);
    return found;
  }

  async function send(channelId: string, message: Message): Promise<MessageRef> {
    const { client, guildId } = now();
    const sent = (await client.rest.post(Routes.channelMessages(channelId), {
      body: messageBody(message, guildId),
    })) as { id: string };
    return { channelId, messageId: sent.id };
  }

  // A channel's messages before one of them, newest first, as many as Discord gives at once.
  const page = (channelId: string, before: string | undefined) =>
    now().client.rest.get(Routes.channelMessages(channelId), {
      query: new URLSearchParams({ limit: `${PAGE}`, ...(before && { before }) }),
    }) as Promise<Listed[]>;

  // The active threads on the four channels, and the archived public ones in which anything may
  // have been written at `since` or later.
  // Archiving a thread stamps the time on it, so that those archived before `since` hold nothing.
  async function threadsSince(since: Date): Promise<ListedThread[]> {
    const { client, guildId, channels } = now();
    const { threads: active } = (await client.rest.get(Routes.guildActiveThreads(guildId))) as {
      threads: ListedThread[];
    };
    const found = new Map(
      active
        .filter(({ parent_id }) => isOneOf(channels, parent_id ?? null))
        .map((thread) => [thread.id, thread]),
    );
    for (const channelId of Object.values(channels)) {
      for (let before: string | undefined, more = true; more; ) {
        const listed = (await client.rest.get(Routes.channelThreads(channelId, "public"), {
          query: new URLSearchParams({ limit: `${PAGE}`, ...(before && { before }) }),
        })) as { threads: ListedThread[]; has_more: boolean };
        for (const thread of listed.threads) found.set(thread.id, thread);
        before = listed.threads.at(-1)?.thread_metadata?.archive_timestamp;
        more = listed.has_more && before !== undefined && new Date(before) >= since;
      }
    }
    return [...found.values()].filter(
      ({ last_message_id }) => !last_message_id || timeOf(last_message_id) >= since,
    );
  }

  // What was written in a channel or a thread at `since` or later.
  async function writtenIn(
    channelId: string,
    since: Date,
    where: Pick<Written, "topLevel" | "ours">,
  ): Promise<Written[]> {
    const { client } = now();
    const found: Written[] = [];
    let before: string | undefined;
    for (;;) {
      const listed = await page(channelId, before);
      for (const { id, type, author, content, edited_timestamp, thread } of listed) {
        const at = timeOf(id);
        if (at < since) return found;
        if (!isWriting(type)) continue;
        found.push({
          ref: { channelId, messageId: id },
          at,
          userId: author.id,
          text: content,
          edited: edited_timestamp !== null,
          own: author.id === client.user.id,
          ...where,
          ...(thread && { threadId: thread.id }),
        });
      }
      before = listed.at(-1)?.id;
      if (listed.length < PAGE) return found;
    }
  }

  return {
    traits: TRAITS,
    async connect(onEvent) {
      const client = new Client({
        intents: [
          GatewayIntentBits.Guilds,
          GatewayIntentBits.GuildMessages,
          GatewayIntentBits.MessageContent,
        ],
        allowedMentions: { parse: [] },
        ...(options.rest && { rest: { api: options.rest } }),
      });
      // Discord.js reconnects by itself. An error it reports, and a close it does not come back
      // from, go to the log, with the token taken out of whatever words they come in. A network
      // error that it only tries again after, it does not report, so that one leaves no line.
      const say = (words: string) =>
        console.error(`Discord: ${words.replaceAll(options.token, "[token]")}`);
      client.on(Events.ShardError, (error) => say(error.message));
      client.on(Events.ShardDisconnect, ({ code }) =>
        say(`the connection is gone for good (close ${code}).`),
      );
      // A listener that fails has failed on one event: the next still reaches it.
      const hand = (event: DoorEvent | undefined) => {
        if (!event) return;
        onEvent(event).catch((error: Error) =>
          console.error(`A Discord event failed: ${error.message}`),
        );
      };
      client.on(Events.InteractionCreate, (interaction) => hand(heard(interaction)));
      // The messages that arrive while the connection is on its way back. They wait for Discord to
      // say whether it replays the gap, so that none is handed on before word of one that is lost.
      let waiting: DoorEvent[] | undefined;
      const backAgain = (first: DoorEvent[]) => {
        const held = waiting ?? [];
        waiting = undefined;
        for (const event of [...first, ...held]) hand(event);
      };
      client.on(Events.ShardReconnecting, () => {
        if (connected) waiting ??= [];
      });
      client.on(Events.ShardResume, () => backAgain([]));
      // The first login comes here too, before the start is over: its gap is the caller's to ask for.
      client.on(Events.ShardReady, () => {
        if (connected) backAgain([{ kind: "gap" }]);
      });
      // A message that arrives before the start is over is let go: it is in the gap that the caller
      // asks for.
      client.on(Events.MessageCreate, (message) => {
        const event = connected && heardMessage(message, connected.channels);
        if (event && waiting) waiting.push(event);
        else hand(event);
      });
      const ready = new Promise<Client<true>>((resolve) =>
        client.once(Events.ClientReady, resolve),
      );
      const mine = { closed: false };
      const cutShort = () => {
        if (mine.closed) throw new Error("The Discord door was closed while it connected.");
      };
      starting = mine;
      try {
        await client.login(options.token);
        cutShort();
        const up = await ready;
        cutShort();
        connected = { client: up, ...place(up), onEvent };
      } catch (error) {
        await client.destroy();
        // The words that the tests of a whole install look for in the service's log.
        throw new Error(`Discord login failed: ${(error as Error).message}`, { cause: error });
      } finally {
        if (starting === mine) starting = undefined;
      }
    },
    async close() {
      const client = connected?.client;
      connected = undefined;
      if (starting) starting.closed = true;
      await client?.destroy();
    },
    async post(channel, message) {
      return send(now().channels[channel], message);
    },
    async edit({ channelId, messageId }, message) {
      const { client, guildId } = now();
      try {
        await client.rest.patch(Routes.channelMessage(channelId, messageId), {
          body: messageBody(message, guildId),
        });
      } catch (error) {
        if (!isGone(error)) throw error;
        throw new MessageGone(error.message, { cause: error });
      }
    },
    async has({ channelId, messageId }) {
      try {
        await now().client.rest.get(Routes.channelMessage(channelId, messageId));
        return true;
      } catch (error) {
        if (!isGone(error)) throw error;
        return false;
      }
    },
    async startThread({ channelId, messageId }, name) {
      try {
        const thread = (await now().client.rest.post(Routes.threads(channelId, messageId), {
          body: { name, auto_archive_duration: ThreadAutoArchiveDuration.OneDay },
        })) as { id: string };
        return thread.id;
      } catch (error) {
        // The thread on a message has the message's own id.
        if (error instanceof DiscordAPIError && error.code === THREAD_THERE) return messageId;
        throw error;
      }
    },
    reply: send,
    async typing(threadId) {
      await now().client.rest.post(Routes.channelTyping(threadId));
    },
    // Read back a page at a time, since anyone may have written between two posts of the bot's.
    async recentOwnPosts(channel, limit) {
      const { client, channels } = now();
      const channelId = channels[channel];
      const own: OwnPost[] = [];
      let before: string | undefined;
      while (own.length < limit) {
        const listed = await page(channelId, before);
        for (const { id, type, author, content, thread } of listed) {
          if (author.id !== client.user.id || type !== MessageType.Default) continue;
          const ref = { channelId, messageId: id };
          own.push({ ref, text: content, ...(thread && { threadId: thread.id }) });
        }
        before = listed.at(-1)?.id;
        if (listed.length < PAGE) break;
      }
      return own.slice(0, limit);
    },
    async writtenSince(since) {
      const { client, channels } = now();
      const found = await writtenIn(channels.chat, since, { topLevel: true, ours: false });
      const written = found.filter(({ own }) => !own);
      for (const { id, owner_id } of await threadsSince(since)) {
        try {
          const ours = owner_id === client.user.id;
          written.push(...(await writtenIn(id, since, { topLevel: false, ours })));
        } catch (error) {
          // A thread that was deleted since it was listed has nothing to answer.
          if (!isGone(error)) throw error;
        }
      }
      return written.sort((a, b) => Number(BigInt(a.ref.messageId) - BigInt(b.ref.messageId)));
    },
    async registerCommands(commands) {
      const { client, guildId } = now();
      await client.rest.put(Routes.applicationGuildCommands(client.application.id, guildId), {
        body: commands.map(commandBody),
      });
    },
    async raise(event) {
      const uses: Use[] = [];
      const respond = recording(uses);
      const whole = event.kind === "message" || event.kind === "gap";
      await now().onEvent(whole ? event : ({ ...event, respond } as DoorEvent));
      return { uses };
    },
  };
}
