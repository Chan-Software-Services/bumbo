// What Discord sends on its gateway when someone uses a command, a select, a button or a form,
// and when someone writes: each in the shape Discord's documentation gives it, with every id, name
// and text made up. Nobody presses anything in a live run, so none of these was taken from one.
import type { FakeMessage, FakeUser } from "./fake-discord.ts";

/** A made-up id for Daniel, the one the dev run of ticket 16 uses too. */
export const DANIEL = "100000000000000001";

export const daniel: FakeUser = {
  id: DANIEL,
  username: "daniel",
  discriminator: "0",
  global_name: null,
  avatar: null,
  bot: false,
};

/** The token Discord gives each interaction to answer it with: made up, and no token of a bot's. */
export const INTERACTION_TOKEN = "made-up-interaction-token";

export interface Where {
  applicationId: string;
  guildId: string;
  channelId: string;
}

const member = () => ({
  nick: null,
  avatar: null,
  roles: [],
  joined_at: "2026-11-01T00:00:00.000000+00:00",
  premium_since: null,
  deaf: false,
  mute: false,
  flags: 0,
  pending: false,
  permissions: "0",
});

const interaction = (where: Where, id: string, type: number, data: unknown, more: object = {}) => ({
  id,
  application_id: where.applicationId,
  type,
  token: INTERACTION_TOKEN,
  version: 1,
  guild_id: where.guildId,
  channel_id: where.channelId,
  channel: { id: where.channelId, type: 0 },
  member: { ...member(), user: daniel },
  data,
  locale: "en-GB",
  guild_locale: "en-US",
  app_permissions: "0",
  entitlements: [],
  authorizing_integration_owners: { "0": where.guildId },
  context: 0,
  ...more,
});

export interface CommandOption {
  name: string;
  /** 3 a string, 4 an integer. */
  type: 3 | 4;
  value: string | number;
}

/** `/name subcommand option: value`. */
export const commandInteraction = (
  where: Where,
  name: string,
  subcommand: string,
  options: CommandOption[],
) =>
  interaction(where, "700000000000000001", 2, {
    id: "700000000000000011",
    name,
    type: 1,
    guild_id: where.guildId,
    options: [{ name: subcommand, type: 1, options }],
  });

/** Options picked in a select on `message`. */
export const selectInteraction = (
  where: Where,
  message: FakeMessage,
  customId: string,
  values: string[],
) =>
  interaction(
    where,
    "700000000000000002",
    3,
    { component_type: 3, custom_id: customId, values },
    { message },
  );

/** A button pressed on `message`. */
export const buttonInteraction = (where: Where, message: FakeMessage, customId: string) =>
  interaction(
    where,
    "700000000000000003",
    3,
    { component_type: 2, custom_id: customId },
    { message },
  );

/** A form sent, with what each of its fields held. */
export const modalInteraction = (where: Where, customId: string, fields: Record<string, string>) =>
  interaction(where, "700000000000000004", 5, {
    custom_id: customId,
    components: Object.entries(fields).map(([id, value]) => ({
      type: 1,
      components: [{ type: 4, custom_id: id, value }],
    })),
  });

/** A message as the gateway announces it: `MESSAGE_CREATE`. */
export const messageCreate = (guildId: string, message: FakeMessage) => ({
  ...message,
  guild_id: guildId,
  member: member(),
});
