// What is Discord's own about a message and a modal, for the port's `traits`.
import type { DoorTraits } from "../port.ts";

export const TRAITS: DoorTraits = {
  messageLength: 2000,
  selectOptions: 25,
  optionLength: 100,
  fieldLength: 4000,
  typingLasts: 10_000,
  bareLinks: String.raw`www\.|discord\.gg/|(?:ptb\.|canary\.)?discord(?:app)?\.com/invite/`,
  mention: (userId) => `<@${userId}>`,
  unmentioned: (text) => text.replace(/^<@[^\s>]+> /, ""),
};
