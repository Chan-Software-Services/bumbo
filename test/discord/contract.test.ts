import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "vitest";
import { doorContract } from "../contract/door.ts";
import { fakeDiscord } from "./fake-discord.ts";
import { openLiveDoor } from "./live.ts";
import { tokenFileIn } from "./token-file.ts";

// The contract on the Discord door by the same way the live run takes it, `openLiveDoor()`, but
// with a stand-in for Discord on this machine: nothing here reaches Discord.
doorContract("the Discord door, on a stand-in", async () => {
  const discord = await fakeDiscord();
  const server = discord.server();
  const dir = mkdtempSync(join(tmpdir(), "bumbo-live-"));
  const tokenFile = tokenFileIn(dir, `${discord.token}\n`);
  const live = await openLiveDoor({ tokenFile, rest: discord.api });

  return {
    ...live,
    someone: live.botId,
    async close() {
      await live.close();
      const kept = Object.values(server.channels).flatMap((id) => discord.messages(id));
      await discord.close();
      rmSync(dir, { recursive: true });
      // The run's end took away all it had posted.
      expect(kept).toEqual([]);
      expect(discord.threads()).toEqual([]);
      expect(discord.commands(server.guildId)).toEqual([]);
    },
  };
});
