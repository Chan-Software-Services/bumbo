import {
  type GuardOptions,
  guardAnswer,
  guardEdit,
  guardFollowUp,
  guardMessage,
  outboundScan,
  splitMessage,
} from "./guard.ts";
import type { Door, DoorEvent, Message, MessageRef, ModalRespond, Respond } from "./port.ts";

/** Puts the outbound guard in front of a door, whichever adapter it is. */
export function guardDoor(door: Door, { danielUserId }: Omit<GuardOptions, "traits">): Door {
  const { traits } = door;
  const options = { danielUserId, traits };
  const send = async (
    message: Message,
    deliver: (piece: Message) => Promise<MessageRef>,
  ): Promise<MessageRef> => {
    const [first, ...rest] = splitMessage(guardMessage(message, options), traits);
    const ref = await deliver(first);
    for (const piece of rest) await deliver(piece);
    return ref;
  };

  const guardRespond = (respond: Respond): Respond => ({
    ack: (text, visibility) => respond.ack(guardAnswer(text, options), visibility),
    defer: (visibility) => respond.defer(visibility),
    followUp: async (text) => {
      for (const piece of guardFollowUp(text, options)) await respond.followUp(piece);
    },
  });
  const guardModalRespond = (respond: ModalRespond): ModalRespond => ({
    ...guardRespond(respond),
    openModal: (modal) => respond.openModal(modal),
  });
  const guardEvent = (event: DoorEvent): DoorEvent => {
    switch (event.kind) {
      case "message":
      case "gap":
        return event;
      case "command":
      case "button":
        return { ...event, respond: guardModalRespond(event.respond) };
      case "select":
      case "modal":
        return { ...event, respond: guardRespond(event.respond) };
    }
  };

  return {
    traits,
    connect: (onEvent) => door.connect((event) => onEvent(guardEvent(event))),
    close: () => door.close(),
    post: (channel, message) => send(message, (piece) => door.post(channel, piece)),
    edit: (ref, message) => door.edit(ref, guardEdit(message, options)),
    has: (ref) => door.has(ref),
    startThread: (ref, name) => door.startThread(ref, outboundScan(name, options)),
    reply: (threadId, message) => send(message, (piece) => door.reply(threadId, piece)),
    typing: (threadId) => door.typing(threadId),
    recentOwnPosts: (channel, limit) => door.recentOwnPosts(channel, limit),
    writtenSince: (since) => door.writtenSince(since),
    registerCommands: (commands) => door.registerCommands(commands),
  };
}
