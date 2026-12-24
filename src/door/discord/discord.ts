// The Discord door: discord.js holds the gateway connection and reads what arrives on it, and
// what Bumbo sends goes to Discord's REST API as wire.ts spells it.
import {
  ApplicationCommandOptionType,
  ChannelType,
  Client,
  ComponentType,
  Events,
  GatewayIntentBits,
  type Guild,
  type Interaction,
  InteractionResponseType,
  MessageFlags,
  Routes,
} from "discord.js";
import type { Settings } from "../../home/settings.ts";
import type { ChannelName, Door, DoorEvent, Message, MessageRef, ModalRespond } from "../port.ts";
import { messageBody, modalBody, pings } from "./wire.ts";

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

/** An event to raise: a message whole, anything else without its `respond`, which the door makes. */
export type Raisable =
  Extract<DoorEvent, { kind: "message" }> | Unanswered<Extract<DoorEvent, { respond: unknown }>>;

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

interface Connected {
  client: Client<true>;
  channels: Record<ChannelName, string>;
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

export function discordDoor(options: DiscordDoorOptions): DiscordDoor {
  let connected: Connected | undefined;

  function now(): Connected {
    if (!connected) throw new Error("The Discord door is not connected.");
    return connected;
  }

  // The channels an earlier start saved hold while the bot is still in that server.
  function place(client: Client<true>): Record<ChannelName, string> {
    const guild = onlyGuild(client);
    const { guildId, channels } = options.settings;
    const { brief, needsYou, chat, activity } = channels;
    if (guildId === guild.id && brief && needsYou && chat && activity) {
      return { brief, needsYou, chat, activity };
    }
    const found = findChannels(guild);
    options.save({ guildId: guild.id, channels: found });
    return found;
  }

  async function send(channelId: string, message: Message): Promise<MessageRef> {
    const sent = (await now().client.rest.post(Routes.channelMessages(channelId), {
      body: messageBody(message),
    })) as { id: string };
    return { channelId, messageId: sent.id };
  }

  const notYet = (): never => {
    throw new Error("Not built yet.");
  };

  return {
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
      // Discord.js reconnects by itself; what it cannot mend it says here.
      client.on(Events.Error, (error) => console.error(`Discord: ${error.message}`));
      // A listener that fails has failed on one event: the next still reaches it.
      const hand = (event: DoorEvent | undefined) => {
        if (!event) return;
        onEvent(event).catch((error: Error) =>
          console.error(`A Discord event failed: ${error.message}`),
        );
      };
      client.on(Events.InteractionCreate, (interaction) => hand(heard(interaction)));
      const ready = new Promise<Client<true>>((resolve) =>
        client.once(Events.ClientReady, resolve),
      );
      try {
        await client.login(options.token);
        connected = { client: await ready, channels: place(await ready), onEvent };
      } catch (error) {
        await client.destroy();
        throw error;
      }
    },
    async close() {
      const client = connected?.client;
      connected = undefined;
      await client?.destroy();
    },
    post: (channel, message) => send(now().channels[channel], message),
    edit: notYet,
    startThread: notYet,
    reply: notYet,
    typing: notYet,
    recentOwnPosts: notYet,
    registerCommands: notYet,
    async raise(event) {
      const uses: Use[] = [];
      const respond = recording(uses);
      await now().onEvent(event.kind === "message" ? event : ({ ...event, respond } as DoorEvent));
      return { uses };
    },
  };
}
