// The door: how Bumbo talks to Daniel. Two adapters keep it: the fake in fake.ts, and Discord in
// discord/discord.ts.

/** The four channels by what Bumbo uses them for. Each adapter holds their ids. */
export type ChannelName = "brief" | "needsYou" | "chat" | "activity";

export interface MessageRef {
  channelId: string;
  messageId: string;
}

export interface SelectMenu {
  kind: "select";
  customId: string;
  placeholder: string;
  /** Whether more than one option can be picked at once. */
  multiple?: boolean;
  /** At most 25. */
  options: { value: string; label: string }[];
}

export interface Button {
  kind: "button";
  customId: string;
  label: string;
  style: "primary" | "secondary" | "success" | "danger";
}

export type Component = SelectMenu | Button;

export interface Message {
  text: string;
  components?: Component[];
  /** No link previews. */
  suppressEmbeds?: boolean;
  /** Who a mention in the text pings. Nobody, when absent. */
  allowedMentions?: { users: string[] };
  /**
   * The text is of outside origin, or a tainted session's reply, so the outbound guard takes its
   * links out. An adapter does not read this.
   */
  untrusted?: boolean;
}

export interface Modal {
  customId: string;
  title: string;
  fields: {
    id: string;
    label: string;
    style: "short" | "paragraph";
    required: boolean;
    maxLength: number;
  }[];
}

export interface Visibility {
  /** Shown to the person who acted and to nobody else. */
  ephemeral: boolean;
}

/**
 * The answer to a command, select, button or form. Each must be given one of `ack`, `defer` or
 * `openModal` within 3 seconds.
 */
export interface Respond {
  ack(text: string, visibility: Visibility): Promise<void>;
  defer(visibility: Visibility): Promise<void>;
  /** The answer that a `defer` promised: more than one when one message cannot hold it. */
  followUp(text: string): Promise<void>;
}

/** Only a command and a button can open a form. */
export interface ModalRespond extends Respond {
  openModal(modal: Modal): Promise<void>;
}

export type DoorEvent =
  | {
      kind: "message";
      userId: string;
      /** Its `channelId` is the thread the message is in, or `#chat` for a top-level one. */
      ref: MessageRef;
      text: string;
      /** In `#chat` itself, not in a thread. */
      topLevel: boolean;
    }
  | {
      kind: "command";
      userId: string;
      name: string;
      subcommand: string;
      options: Record<string, string | number>;
      respond: ModalRespond;
    }
  | { kind: "select"; userId: string; customId: string; values: string[]; respond: Respond }
  | { kind: "button"; userId: string; customId: string; respond: ModalRespond }
  | {
      kind: "modal";
      userId: string;
      customId: string;
      fields: Record<string, string>;
      respond: Respond;
    };

export interface CommandSpec {
  name: string;
  description: string;
  subcommands: {
    name: string;
    description: string;
    options: {
      name: string;
      description: string;
      type: "string" | "integer";
      required: boolean;
      choices?: string[];
    }[];
  }[];
}

export interface OwnPost {
  ref: MessageRef;
  text: string;
  /** The thread on this post, if it has one. */
  threadId?: string;
}

/** What `edit` throws when the door no longer has the message: it, or its channel, was deleted. */
export class MessageGone extends Error {}

export interface Door {
  /** Logs in and hands every event from then on to `onEvent`. */
  connect(onEvent: (event: DoorEvent) => Promise<void>): Promise<void>;
  close(): Promise<void>;
  post(channel: ChannelName, message: Message): Promise<MessageRef>;
  edit(ref: MessageRef, message: Message): Promise<void>;
  /** Whether a message is still there. Rejects when the door cannot be asked. */
  has(ref: MessageRef): Promise<boolean>;
  /** Opens a thread on a message and returns the thread's id. */
  startThread(ref: MessageRef, name: string): Promise<string>;
  reply(threadId: string, message: Message): Promise<MessageRef>;
  /** Shows the typing indicator for up to 10 seconds. */
  typing(threadId: string): Promise<void>;
  /** Bumbo's own latest posts in a channel, newest first. */
  recentOwnPosts(channel: ChannelName, limit: number): Promise<OwnPost[]>;
  registerCommands(commands: CommandSpec[]): Promise<void>;
}
