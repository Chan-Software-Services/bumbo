import { type FakeDoor, fakeDoor } from "../../src/door/fake.ts";
import type { ChannelName, CommandSpec, MessageRef } from "../../src/door/port.ts";
import { doorContract } from "../contract/door.ts";

doorContract("the fake door", () => {
  const fake = fakeDoor();
  // The fake tells no ref of a reply it keeps, so each is noted as it is handed out.
  const replied: MessageRef[] = [];
  const door: FakeDoor = {
    ...fake,
    reply: async (threadId, message) => {
      const ref = await fake.reply(threadId, message);
      replied.push(ref);
      return ref;
    },
  };

  // The fake keeps its posts in the order it hands out their refs.
  async function kept({ channelId, messageId }: MessageRef) {
    const channel = channelId as ChannelName;
    const refs = (await fake.recentOwnPosts(channel, Number.POSITIVE_INFINITY)).reverse();
    const at = refs.findIndex(({ ref }) => ref.messageId === messageId);
    return at >= 0 ? fake.posts(channel)[at] : undefined;
  }

  // And its replies in a thread likewise.
  function keptReply({ channelId, messageId }: MessageRef) {
    const there = replied.filter((ref) => ref.channelId === channelId);
    const at = there.findIndex((ref) => ref.messageId === messageId);
    return at >= 0 ? fake.replies(channelId)[at] : undefined;
  }

  return {
    door,
    someone: "100000000000000002",
    seen: async (ref) => {
      const message = (await kept(ref)) ?? keptReply(ref);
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
    remove: (ref) => fake.remove(ref),
    commands: async () =>
      fake.calls.findLast(({ name }) => name === "registerCommands")?.args[0] as CommandSpec[],
    close: async () => fake.check(),
  };
});
