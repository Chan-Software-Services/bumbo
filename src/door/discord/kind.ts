// Discord as a kind of door: what `src/door/doors.ts` chooses.
import { type Settings, SettingsError } from "../../home/settings.ts";
import type { DoorKind } from "../port.ts";
import { discordDoor } from "./discord.ts";
import { inviteUrl } from "./invite.ts";

/** The bot's token, by its name in the secrets file. */
const TOKEN = "DISCORD_TOKEN";

/** Throws, naming the keys, when an id among the settings is none of Discord's, which are digits. */
function checkIds({ danielUserId, guildId, channels }: Settings): void {
  const ids = {
    danielUserId,
    guildId,
    "channels.brief": channels.brief,
    "channels.needsYou": channels.needsYou,
    "channels.chat": channels.chat,
    "channels.activity": channels.activity,
  };
  const refused = Object.entries(ids)
    .filter(([, id]) => id !== undefined && !/^\d+$/.test(id))
    .map(([key]) => `${key}: not a Discord id`);
  if (refused.length > 0) throw new SettingsError(refused.join("; "));
}

export const DISCORD: DoorKind = {
  secrets: [TOKEN],
  open({ secret, settings, save, address }) {
    checkIds(settings);
    return discordDoor({ token: secret(TOKEN), settings, save, rest: address });
  },
  inviteUrl: ({ secret, address }) => inviteUrl({ token: secret(TOKEN), rest: address }),
};
