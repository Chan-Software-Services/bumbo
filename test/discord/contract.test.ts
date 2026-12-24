import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "vitest";
import { doorContract } from "../contract/door.ts";
import { fakeDiscord } from "./fake-discord.ts";
import { openLiveDoor } from "./live.ts";

// The contract on the Discord door by the same way the live run takes it, `openLiveDoor()`, but
// with a stand-in for Discord on this machine: nothing here reaches Discord.
doorContract("the Discord door, on a stand-in", async () => {
  const discord = await fakeDiscord();
  const home = discord.home();
  const dir = mkdtempSync(join(tmpdir(), "bumbo-live-"));
  const tokenFile = join(dir, "discord-token");
  writeFileSync(tokenFile, `${discord.token}\n`);
  chmodSync(tokenFile, 0o600);
  const live = await openLiveDoor({ tokenFile, rest: discord.api });

  return {
    ...live,
    someone: live.botId,
    async close() {
      await live.close();
      const kept = Object.values(home.channels).flatMap((id) => discord.messages(id));
      await discord.close();
      rmSync(dir, { recursive: true });
      // The run's end took away all it had posted.
      expect(kept).toEqual([]);
      expect(discord.threads()).toEqual([]);
      expect(discord.commands(home.guildId)).toEqual([]);
    },
  };
});
