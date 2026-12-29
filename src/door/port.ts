// The door: how Bumbo talks to Daniel. Two adapters keep it: the fake in fake.ts, and the real one
// that doors.ts chooses.
import type { Settings } from "../home/settings.ts";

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
  /** No more than the door's `selectOptions`. */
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
  /**
   * A message that this one points to. The adapter writes the link at the text's end, past the
   * outbound guard, which would take it out of an untrusted text.
   */
  link?: MessageRef;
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
      /** When it was written, by the door's clock. */
      at: Date;
      text: string;
      /** In `#chat` itself, not in a thread. */
      topLevel: boolean;
    }
  /** The door is back after a time whose messages it will not hand on: `writtenSince` has them. */
  | { kind: "gap" }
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

/** A message that is in the door's history, from anyone. */
export interface Written {
  ref: MessageRef;
  /** When it was written, by the door's clock. */
  at: Date;
  userId: string;
  text: string;
  /** Whether it was changed after it was posted. */
  edited: boolean;
  /** In `#chat` itself, not in a thread. */
  topLevel: boolean;
  /** Whether Bumbo wrote it. */
  own: boolean;
  /** The thread that is on it, if it has one. */
  threadId?: string;
  /** Whether it is in a thread that Bumbo opened. */
  ours: boolean;
}

/** What `edit` throws when the door no longer has the message: it, or its channel, was deleted. */
export class MessageGone extends Error {}

/** What is a door's own, which its adapter gives and nothing else holds. */
export interface DoorTraits {
  /** The longest message, in characters. */
  messageLength: number;
  /** The most options of a select, and the longest label of one. */
  selectOptions: number;
  optionLength: number;
  /** The longest text that a field of a modal takes, in characters. */
  fieldLength: number;
  /** How long the typing indicator shows, in milliseconds. */
  typingLasts: number;
  /** What the door links without a scheme, as the source of a pattern. */
  bareLinks: string;
  /** The words that mention a user. */
  mention(userId: string): string;
  /** A text without the mention before it, whoever's it is. Any other text comes back as it is. */
  unmentioned(text: string): string;
}

export interface Door {
  readonly traits: DoorTraits;
  /**
   * Logs in and hands every event from then on to `onEvent`. What was written before it, or while
   * the connection was gone for good, comes only from `writtenSince`: a `gap` says when to ask.
   */
  connect(onEvent: (event: DoorEvent) => Promise<void>): Promise<void>;
  close(): Promise<void>;
  post(channel: ChannelName, message: Message): Promise<MessageRef>;
  edit(ref: MessageRef, message: Message): Promise<void>;
  /** Whether a message is still there. Rejects when the door cannot be asked. */
  has(ref: MessageRef): Promise<boolean>;
  /**
   * Opens a thread on a message and returns the thread's id: that of the thread it has, when it has
   * one already.
   */
  startThread(ref: MessageRef, name: string): Promise<string>;
  reply(threadId: string, message: Message): Promise<MessageRef>;
  /** Shows the typing indicator for as long as the door's `typingLasts`. */
  typing(threadId: string): Promise<void>;
  /** Bumbo's own latest posts in a channel, newest first. */
  recentOwnPosts(channel: ChannelName, limit: number): Promise<OwnPost[]>;
  /**
   * All that is written at `since` or later in `#chat` and in the threads of the four channels,
   * archived public ones too, oldest first. Bumbo's own posts are among it only in threads. It rejects
   * when any part of it cannot be read, so that a part is never taken for the whole.
   */
  writtenSince(since: Date): Promise<Written[]>;
  registerCommands(commands: CommandSpec[]): Promise<void>;
}

/** What a door is reached with. */
export interface DoorAccess {
  /** The value of one of the kind's `secrets`; throws when it is not set. */
  secret(name: string): string;
  /** The address of the door's server, for a test's stand-in. */
  address?: string;
}

export interface DoorOptions extends DoorAccess {
  settings: Settings;
  /** Keeps the ids this start found, for the next. */
  save(found: Pick<Settings, "guildId" | "channels">): void;
}

/** A way to talk to Daniel, as the command chooses it: what it needs before there is a door. */
export interface DoorKind {
  /** The names the door's secrets have in the secrets file, which no harness is given. */
  secrets: readonly string[];
  /** Throws a `SettingsError`, naming the keys, when an id among the settings is none of the door's. */
  checkIds(settings: Settings): void;
  /** Makes the door, not yet connected, from settings that `checkIds` takes. */
  open(options: DoorOptions): Door;
  /** The link that lets the bot into Daniel's server. */
  inviteUrl(access: DoorAccess): Promise<string>;
}
