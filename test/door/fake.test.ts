import { fakeDoor } from "../../src/door/fake.ts";
import type { ChannelName, CommandSpec, MessageRef } from "../../src/door/port.ts";
import { doorContract } from "../contract/door.ts";

doorContract("the fake door", () => {
  const door = fakeDoor();

  // The fake keeps its posts in the order it hands out their refs.
  async function kept({ channelId, messageId }: MessageRef) {
    const channel = channelId as ChannelName;
    const refs = (await door.recentOwnPosts(channel, Number.POSITIVE_INFINITY)).reverse();
    const at = refs.findIndex(({ ref }) => ref.messageId === messageId);
    return at >= 0 ? door.posts(channel)[at] : undefined;
  }

  return {
    door,
    someone: "100000000000000002",
    seen: async (ref) => {
      const message = (await kept(ref)) ?? door.replies(ref.channelId).at(-1);
      if (!message) throw new Error(`The fake door has no message ${ref.messageId}`);
      const allowed = message.allowedMentions?.users;
      const named = [...message.text.matchAll(/<@(\d+)>/g)].map(([, id]) => String(id));
      return {
        text: message.text,
        suppressEmbeds: message.suppressEmbeds === true,
        mentions: named.filter((id) => !allowed || allowed.includes(id)),
        components: message.components ?? [],
      };
    },
    commands: async () =>
      door.calls.findLast(({ name }) => name === "registerCommands")?.args[0] as CommandSpec[],
    close: async () => door.check(),
  };
});
