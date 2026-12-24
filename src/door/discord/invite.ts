// The link that invites Bumbo's bot to a server, with what it may do there and no more.
import { DiscordAPIError, OAuth2Scopes, PermissionFlagsBits, REST, Routes } from "discord.js";

const SCOPES = [OAuth2Scopes.Bot, OAuth2Scopes.ApplicationsCommands];

const PERMISSIONS =
  PermissionFlagsBits.ViewChannel |
  PermissionFlagsBits.SendMessages |
  PermissionFlagsBits.SendMessagesInThreads |
  PermissionFlagsBits.CreatePublicThreads |
  PermissionFlagsBits.ManageThreads |
  PermissionFlagsBits.ReadMessageHistory |
  PermissionFlagsBits.UseApplicationCommands;

export interface InviteOptions {
  token: string;
  /** Discord's REST address, for a test's stand-in. */
  rest?: string;
}

/** The invite link of the bot the token belongs to, which Discord is asked for. */
export async function inviteUrl({ token, rest }: InviteOptions): Promise<string> {
  const discord = new REST(rest ? { api: rest } : {}).setToken(token);
  const application = await discord.get(Routes.currentApplication()).catch((error: unknown) => {
    if (error instanceof DiscordAPIError && error.status === 401) {
      throw new Error("Discord did not take the bot token.");
    }
    throw error;
  });
  const query = new URLSearchParams({
    client_id: (application as { id: string }).id,
    scope: SCOPES.join(" "),
    permissions: `${PERMISSIONS}`,
  });
  return `https://discord.com/oauth2/authorize?${query}`;
}
