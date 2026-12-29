import {
  type ChannelName,
  type Door,
  type DoorEvent,
  type DoorTraits,
  type Message,
  MessageGone,
  type MessageRef,
  type Modal,
  type ModalRespond,
  type Visibility,
} from "./port.ts";

/** One call to the door, or one use of a `respond`. */
export interface FakeCall {
  name: string;
  args: unknown[];
  failed: boolean;
}

/** An event for a test to raise: the door adds what it makes itself. */
export type FakeEvent =
  | ({ kind: "message" } & FakeWriting)
  | { kind: "gap" }
  | Unanswered<Extract<DoorEvent, { respond: unknown }>>;

/** What someone writes: in `#chat`, unless a thread is named. */
export interface FakeWriting {
  userId: string;
  text: string;
  threadId?: string;
}

type Unanswered<E> = E extends unknown ? Omit<E, "respond"> : never;

export interface Raised {
  /** What the event's `respond` was used for. */
  uses: FakeCall[];
  /** A raised message. */
  ref?: MessageRef;
}

/** A door with no server behind it, which keeps its messages and records every call. */
export interface FakeDoor extends Door {
  readonly calls: FakeCall[];
  /** Makes the next `count` calls fail. */
  failNext(count: number): void;
  /** Deletes a message, as someone in the server would. */
  remove(ref: MessageRef): void;
  raise(event: FakeEvent): Promise<Raised>;
  /** Someone writes and no event tells of it, as when nothing is connected. */
  write(writing: FakeWriting): MessageRef;
  /** Changes the text of a message, as whoever wrote it would, and no event tells of it. */
  rewrite(ref: MessageRef, text: string): void;
  /** The clock that messages are written by. */
  now: () => Date;
  /** Bumbo's posts in a channel as they are now, oldest first. */
  posts(channel: ChannelName): Message[];
  /** Bumbo's replies in a thread as they are now, oldest first. */
  replies(threadId: string): Message[];
  /**
   * Throws if any event's `respond` was not used, used twice, or left without its follow-up: a
   * test calls it at its end.
   */
  check(): void;
}

interface Stored {
  ref: MessageRef;
  message: Message;
  edited: boolean;
  own: boolean;
  userId: string;
  at: Date;
  threadId?: string;
}

/** The fake door's own user. */
const BUMBO = "bumbo";

interface Answer {
  event: string;
  uses: FakeCall[];
  deferred: boolean;
  followedUp: boolean;
}

/** The fake door's own, unless a test asks for others. */
const TRAITS: DoorTraits = {
  messageLength: 2000,
  selectOptions: 25,
  optionLength: 100,
  fieldLength: 4000,
  typingLasts: 10_000,
  bareLinks: String.raw`www\.`,
  mention: (userId) => `<@${userId}>`,
  unmentioned: (text) => text.replace(/^<@[^\s>]+> /, ""),
};

export function fakeDoor(others: Partial<DoorTraits> = {}): FakeDoor {
  const traits = { ...TRAITS, ...others };
  const calls: FakeCall[] = [];
  const messages: Stored[] = [];
  const threads = new Set<string>();
  const answers: Answer[] = [];
  const violations: string[] = [];
  let failures = 0;
  let ids = 0;
  let onEvent: ((event: DoorEvent) => Promise<void>) | undefined;

  function record(name: string, args: unknown[]): FakeCall {
    const call = { name, args: structuredClone(args), failed: failures > 0 };
    calls.push(call);
    if (call.failed) failures -= 1;
    return call;
  }

  function throwIfFailed(call: FakeCall): void {
    if (call.failed) throw new Error(`The fake door was told to fail: ${call.name}`);
  }

  function called(name: string, ...args: unknown[]): void {
    throwIfFailed(record(name, args));
  }

  /** Refuses what is over the door's limits, as a real one does. */
  function fits({ text, components = [] }: Message): void {
    if (text.length > traits.messageLength) throw new Error("The message is too long");
    for (const component of components) {
      if (component.kind !== "select") continue;
      const { options } = component;
      if (options.length > traits.selectOptions) throw new Error("The select has too many options");
      if (options.some(({ label }) => label.length > traits.optionLength)) {
        throw new Error("An option's label is too long");
      }
    }
  }

  function keep(channelId: string, message: Message, userId: string): Stored {
    ids += 1;
    const ref = { channelId, messageId: `m${ids}` };
    const own = userId === BUMBO;
    const stored = {
      ref,
      message: structuredClone(message),
      edited: false,
      own,
      userId,
      at: door.now(),
    };
    messages.push(stored);
    return stored;
  }

  const lookUp = ({ channelId, messageId }: MessageRef): Stored | undefined =>
    messages.find(({ ref }) => ref.messageId === messageId && ref.channelId === channelId);

  function find(ref: MessageRef): Stored {
    const found = lookUp(ref);
    if (!found) throw new MessageGone(`The fake door has no message ${ref.messageId}`);
    return found;
  }

  function thread(threadId: string): string {
    if (!threads.has(threadId)) throw new Error(`The fake door has no thread ${threadId}`);
    return threadId;
  }

  function write({ userId, text, threadId }: FakeWriting): Stored {
    return keep(threadId ? thread(threadId) : "chat", { text }, userId);
  }

  function change(stored: Stored, message: Message): void {
    stored.message = structuredClone(message);
    stored.edited = true;
  }

  const own = (channelId: string): Stored[] =>
    messages.filter((stored) => stored.own && stored.ref.channelId === channelId);

  const copies = (channelId: string): Message[] =>
    own(channelId).map((stored) => structuredClone(stored.message));

  function violate(answer: Answer, what: string): never {
    const violation = `${answer.event}: ${what}`;
    violations.push(violation);
    throw new Error(violation);
  }

  function respondTo(answer: Answer, kind: DoorEvent["kind"]): ModalRespond {
    function use(name: string, ...args: unknown[]): void {
      const call = record(name, args);
      answer.uses.push(call);
      throwIfFailed(call);
    }
    function first(name: string, ...args: unknown[]): void {
      if (answer.uses.length > 0) violate(answer, "respond was used twice");
      use(name, ...args);
    }
    return {
      ack: async (text: string, visibility: Visibility) => first("ack", text, visibility),
      defer: async (visibility: Visibility) => {
        first("defer", visibility);
        answer.deferred = true;
      },
      followUp: async (text: string) => {
        if (!answer.deferred) violate(answer, "followUp without a defer");
        use("followUp", text);
        answer.followedUp = true;
      },
      openModal: async (modal: Modal) => {
        if (kind !== "command" && kind !== "button") {
          throw new Error(`${answer.event}: a ${kind} cannot open a form`);
        }
        first("openModal", modal);
      },
    };
  }

  const door: FakeDoor = {
    traits,
    calls,
    connect: async (handle) => {
      called("connect");
      onEvent = handle;
    },
    close: async () => {
      called("close");
      onEvent = undefined;
    },
    post: async (channel, message) => {
      called("post", channel, message);
      fits(message);
      return { ...keep(channel, message, BUMBO).ref };
    },
    edit: async (ref, message) => {
      called("edit", ref, message);
      fits(message);
      const stored = find(ref);
      if (!stored.own) throw new Error("The fake door edits only Bumbo's own messages");
      change(stored, message);
    },
    has: async (ref) => {
      called("has", ref);
      return lookUp(ref) !== undefined;
    },
    startThread: async (ref, name) => {
      called("startThread", ref, name);
      const stored = find(ref);
      if (stored.threadId) return stored.threadId;
      ids += 1;
      stored.threadId = `t${ids}`;
      threads.add(stored.threadId);
      return stored.threadId;
    },
    reply: async (threadId, message) => {
      called("reply", threadId, message);
      fits(message);
      return { ...keep(thread(threadId), message, BUMBO).ref };
    },
    typing: async (threadId) => {
      called("typing", threadId);
      thread(threadId);
    },
    recentOwnPosts: async (channel, limit) => {
      called("recentOwnPosts", channel, limit);
      return own(channel)
        .reverse()
        .slice(0, limit)
        .map(({ ref, message, threadId }) => ({
          ref: { ...ref },
          text: message.text,
          ...(threadId ? { threadId } : {}),
        }));
    },
    writtenSince: async (since) => {
      called("writtenSince", since);
      return messages
        .filter(({ at }) => at >= since)
        .filter(({ ref, own }) => threads.has(ref.channelId) || (ref.channelId === "chat" && !own))
        .map(({ ref, at, userId, message, edited, own, threadId }) => ({
          ref: { ...ref },
          at,
          userId,
          text: message.text,
          edited,
          topLevel: ref.channelId === "chat",
          own,
          ...(threadId ? { threadId } : {}),
          ours: threads.has(ref.channelId),
        }))
        .sort((one, other) => one.at.getTime() - other.at.getTime());
    },
    registerCommands: async (commands) => {
      called("registerCommands", commands);
    },

    failNext: (count) => {
      failures = count;
    },
    remove: (ref) => void messages.splice(messages.indexOf(find(ref)), 1),
    raise: async (event) => {
      if (!onEvent) throw new Error("Nothing is connected to the fake door");
      if (event.kind === "message") {
        const { userId, text, threadId } = event;
        const { ref, at } = write(event);
        await onEvent({ kind: "message", userId, ref: { ...ref }, at, text, topLevel: !threadId });
        return { uses: [], ref: { ...ref } };
      }
      if (event.kind === "gap") {
        await onEvent(event);
        return { uses: [] };
      }
      const what = event.kind === "command" ? `${event.name} ${event.subcommand}` : event.customId;
      const answer: Answer = {
        event: `${event.kind} ${what}`,
        uses: [],
        deferred: false,
        followedUp: false,
      };
      answers.push(answer);
      const before = violations.length;
      try {
        await onEvent({ ...event, respond: respondTo(answer, event.kind) } as DoorEvent);
      } finally {
        // A handler that threw left its event unanswered all the same.
        if (answer.uses.length === 0) violations.push(`${answer.event}: respond was not used`);
      }
      // A handler that caught a recorded violation does not get away with it.
      if (violations.length > before) throw new Error(violations[before]);
      return { uses: answer.uses };
    },
    write: (writing) => ({ ...write(writing).ref }),
    rewrite: (ref, text) => change(find(ref), { text }),
    now: () => new Date(),
    posts: copies,
    replies: (threadId) => copies(thread(threadId)),
    check: () => {
      const unanswered = answers
        .filter((answer) => answer.deferred && !answer.followedUp)
        .map((answer) => `${answer.event}: defer was never followed up`);
      const all = [...violations, ...unanswered];
      if (all.length > 0) throw new Error(all.join("; "));
    },
  };
  return door;
}
