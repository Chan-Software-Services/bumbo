// Which of Daniel's messages in a thread were answered, told from the thread alone.
import type { Written } from "../door/port.ts";

/** Messages of Daniel's that were asked together, and what Bumbo posted after them. */
export interface Exchange {
  asked: Written[];
  /** The text of each answer, whole when it was split. */
  answers: string[];
}

/** How full two posts in a row must be to be one answer that was split. */
const SPLIT = 0.9;

/**
 * The exchanges of a thread's messages, given oldest first with only Daniel's and Bumbo's in them.
 * A message begins a new one when each before it has its answer. Until then it joins the open one,
 * as the thread does not say which of the two an answer is to.
 */
export function exchanges(messages: Written[], messageLength: number): Exchange[] {
  const all: Exchange[] = [];
  let last: Written | undefined;
  for (const message of messages) {
    const open = all.at(-1);
    if (!message.own) {
      if (open && !isAnswered(open)) open.asked.push(message);
      else all.push({ asked: [message], answers: [] });
    } else if (last?.own && last.text.length + message.text.length >= SPLIT * messageLength) {
      open?.answers.splice(-1, 1, `${open.answers.at(-1)}\n${message.text}`);
    } else {
      // What comes before any message of Daniel's answers one that is not among these.
      open?.answers.push(message.text);
    }
    last = message;
  }
  return all;
}

/** Whether every message of an exchange has an answer. */
export const isAnswered = ({ asked, answers }: Exchange): boolean => answers.length >= asked.length;
