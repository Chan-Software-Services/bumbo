// A plain script on the live door, as the dev run is one, for live-run.test.ts to start, cut
// short and watch. It is given a temporary token file and a stand-in's address, never Discord's.
import { COMMANDS } from "../../src/door/commands.ts";
import { liveRun } from "./live.ts";

const [tokenFile, rest, mode] = process.argv.slice(2);
if (!tokenFile || !rest || !mode)
  throw new Error("usage: live-child.ts <token file> <rest> <mode>");

await liveRun(
  async ({ door }) => {
    await door.connect(async () => {});
    const ref = await door.post("activity", { text: "[test] A made-up day." });
    const thread = await door.startThread(ref, "[test] A made-up thread");
    await door.reply(thread, { text: "[test] A made-up reply." });
    await door.registerCommands(COMMANDS);
    console.log("posted");
    if (mode === "throws") throw new Error("The made-up run went wrong.");
    // Is still sending when a signal cuts it short.
    if (mode === "sends") await door.post("chat", { text: "[test] A made-up late line." });
    // Stays up until a signal cuts it short.
    if (mode === "waits") await new Promise(() => setInterval(() => {}, 1000));
  },
  { tokenFile, rest },
);
