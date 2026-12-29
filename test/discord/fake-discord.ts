// A stand-in for Discord: its REST API over HTTP, and a gateway that counts who connects to it.
// It keeps servers, channels, threads, messages and slash commands, records every request, and
// can be told to fail. Every id and every text in it is made up.
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";

export interface FakeRequest {
  method: string;
  /** Under the API's version, with its query: `/channels/1/messages?limit=100`. */
  path: string;
  body: unknown;
}

export interface FakeUser {
  id: string;
  username: string;
  discriminator: string;
  global_name: null;
  avatar: null;
  bot: boolean;
}

export interface FakeMessage {
  id: string;
  channel_id: string;
  author: FakeUser;
  content: string;
  timestamp: string;
  type: number;
  flags: number;
  components: unknown[];
  mentions: FakeUser[];
  thread?: FakeChannel;
  [more: string]: unknown;
}

export interface FakeChannel {
  id: string;
  guild_id: string;
  name: string;
  /** 0 a text channel, 11 a public thread. */
  type: number;
  parent_id?: string;
  owner_id?: string;
  thread_metadata?: { archived: boolean; archive_timestamp: string; auto_archive_duration: number };
  [more: string]: unknown;
}

/**
 * The four channels as Bumbo's server names them: the fake's own list, not the adapter's, so a
 * name the adapter gets wrong is a channel it does not find here.
 */
export const CHANNEL_NAMES = {
  brief: "brief",
  needsYou: "needs-you",
  chat: "chat",
  activity: "activity",
} as const;

export interface FakeServer {
  guildId: string;
  channels: Record<keyof typeof CHANNEL_NAMES, string>;
}

export interface FakeDiscord {
  /** The REST address, as a client's `rest.api` takes it. */
  readonly api: string;
  /** What the bot logs in with: not shaped like a real token. */
  readonly token: string;
  readonly applicationId: string;
  /** Someone who is not the bot. */
  readonly someone: FakeUser;
  readonly requests: FakeRequest[];
  /** How many times the gateway was connected to. */
  readonly connections: number;
  /** How many gateway connections are open now. */
  readonly open: number;
  /** Adds a server the bot is in. */
  guild(name?: string): string;
  channel(guildId: string, name: string): string;
  /** Adds one server with the four channels. */
  server(): FakeServer;
  /**
   * Puts a message in a channel or thread, the bot's unless `by` says whose, an ordinary one
   * unless `type` says, written now unless `at` says.
   */
  say(
    channelId: string,
    content: string,
    more?: { by?: FakeUser; at?: string; type?: number },
  ): string;
  /** Puts a thread on a message, the bot's unless `by` says whose, archived at `at` if it is. */
  thread(
    channelId: string,
    messageId: string,
    more?: { by?: FakeUser; archived?: boolean; name?: string; at?: string },
  ): string;
  /** Deletes a message, as someone in the server would. */
  remove(channelId: string, messageId: string): void;
  /** A channel's or thread's messages as they are now, oldest first. */
  messages(channelId: string): FakeMessage[];
  /** Every thread there is now. */
  threads(): FakeChannel[];
  commands(guildId: string): unknown[];
  /** Registers a command as a run before this one left it. */
  leaveCommand(guildId: string, name: string): void;
  /**
   * Makes matching requests fail from now on, `times` times or for good: with a status, or by
   * dropping the connection. A 429 is answered with `retry_after` 0.05 seconds.
   */
  fail(
    method: string,
    path: RegExp,
    how: number | "drop",
    times?: number,
  ): { readonly hits: number };
  /** Makes matching requests take `ms` from now on: each is done, and answered, only then. */
  slow(method: string, path: RegExp, ms: number): void;
  /** Keeps requests like this unanswered until what it returns is called. */
  hold(method: string, path: RegExp): () => void;
  /** How many threads one page of archived threads holds. */
  archivedPage: number;
  /** Whether the gateway says hello to who connects: a client that gets none waits for it. */
  greets: boolean;
  /** Whether a client that comes back may resume: it is then sent the events it missed. */
  resumes: boolean;
  /** Called when a client has logged in on the gateway, before it is sent its servers. */
  loggedIn: () => void;
  /** Sends a gateway event to everyone connected. */
  dispatch(type: string, data: unknown): void;
  /** Closes the gateway on everyone connected, with a close code as Discord gives one. */
  hangUp(code: number): void;
  close(): Promise<void>;
}

/** The time from which Discord's ids count theirs. */
const DISCORD_EPOCH = 1_420_070_400_000;
const WEBSOCKET_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const VERSION = "/api/v10";

interface Failure {
  method: string;
  path: RegExp;
  how: number | "drop";
  left: number;
  hits: number;
}

interface Answer {
  status: number;
  json?: unknown;
  headers?: Record<string, string>;
}

type Route = [
  method: string,
  path: RegExp,
  handle: (ids: string[], query: URLSearchParams, body: Record<string, unknown>) => Answer,
];

export async function fakeDiscord(): Promise<FakeDiscord> {
  const token = "made-up-bumbo-test-token";
  const user = (id: string, username: string, bot: boolean): FakeUser => ({
    id,
    username,
    discriminator: "0",
    global_name: null,
    avatar: null,
    bot,
  });
  const bot = user("900000000000000001", "bumbo-test", true);
  const someone = user("100000000000000002", "someone", false);
  const applicationId = "900000000000000002";
  const users = new Map([bot, someone].map((each) => [each.id, each]));

  const guilds = new Map<string, { id: string; name: string }>();
  const channels = new Map<string, FakeChannel>();
  const messages = new Map<string, FakeMessage[]>();
  const commands = new Map<string, Record<string, unknown>[]>();
  const requests: FakeRequest[] = [];
  const failures: Failure[] = [];
  const slowed: { method: string; path: RegExp; ms: number }[] = [];
  const holds: { method: string; path: RegExp; released: Promise<void> }[] = [];
  const sockets = new Set<Duplex>();
  /** The connections that are logged in: only these are sent events. */
  const listening = new Set<Duplex>();
  const events: { s: number }[] = [];
  let connections = 0;
  let sequence = 0;
  let last = 0n;
  let clock = Date.parse("2026-11-02T09:00:00.000Z");

  // An id tells its time, as Discord's do, so that "before this id" means "older than it".
  function nextId(at = clock): string {
    last += 1n;
    return String((BigInt(at - DISCORD_EPOCH) << 22n) + last);
  }

  function nextTime(): string {
    clock += 1000;
    return new Date(clock).toISOString();
  }

  const missing = (what: "Channel" | "Message"): Answer => ({
    status: 404,
    // Discord's own codes, which tell what it is that is not there.
    json: { message: `Unknown ${what}`, code: what === "Channel" ? 10003 : 10008 },
  });

  function mentioned(content: string, allowed: unknown): FakeUser[] {
    const rule = (allowed ?? { parse: ["users"] }) as { parse?: string[]; users?: string[] };
    const named = [...content.matchAll(/<@(\d+)>/g)].map((match) => match[1] as string);
    return [...new Set(named)]
      .filter((id) => rule.parse?.includes("users") || rule.users?.includes(id))
      .flatMap((id) => users.get(id) ?? []);
  }

  function keep(
    channelId: string,
    content: string,
    more: Partial<FakeMessage> = {},
    by: FakeUser = bot,
  ): FakeMessage {
    const timestamp = more.timestamp ?? nextTime();
    const message: FakeMessage = {
      id: nextId(Date.parse(timestamp)),
      channel_id: channelId,
      author: by,
      content,
      timestamp,
      edited_timestamp: null,
      tts: false,
      mention_everyone: false,
      mentions: [],
      mention_roles: [],
      attachments: [],
      embeds: [],
      pinned: false,
      type: 0,
      flags: 0,
      components: [],
      ...more,
    };
    const list = messages.get(channelId);
    if (!list) throw new Error(`The fake Discord has no channel ${channelId}`);
    list.push(message);
    list.sort((a, b) => Number(BigInt(a.id) - BigInt(b.id)));
    const channel = channels.get(channelId);
    if (channel?.type === 11) channel.last_message_id = message.id;
    // Whoever is connected hears of every message, the bot's own included.
    fake.dispatch("MESSAGE_CREATE", {
      ...message,
      guild_id: channel?.guild_id,
      member: {
        roles: [],
        joined_at: "2026-11-01T00:00:00.000000+00:00",
        deaf: false,
        mute: false,
      },
    });
    return message;
  }

  function addChannel(channel: FakeChannel): FakeChannel {
    channels.set(channel.id, channel);
    messages.set(channel.id, []);
    return channel;
  }

  function startThread(
    channelId: string,
    messageId: string,
    name: string,
    by: FakeUser,
    archived: boolean,
    at = nextTime(),
  ): FakeChannel {
    const parent = channels.get(channelId);
    const starter = messages.get(channelId)?.find((message) => message.id === messageId);
    if (!parent || !starter) throw new Error(`The fake Discord has no message ${messageId}`);
    // A thread on a message has the message's id.
    const thread = addChannel({
      id: messageId,
      guild_id: parent.guild_id,
      name,
      type: 11,
      parent_id: channelId,
      owner_id: by.id,
      thread_metadata: { archived, archive_timestamp: at, auto_archive_duration: 1440 },
      message_count: 0,
      member_count: 1,
    });
    starter.thread = thread;
    fake.dispatch("THREAD_CREATE", { ...thread, newly_created: true });
    // Its first message stands for the one it was started on, and is that one's author's.
    keep(thread.id, "", { type: 21, timestamp: at }, starter.author);
    return thread;
  }

  /** Whether Discord refuses a message for its length or for a select of it. */
  function tooMuch(body: Record<string, unknown>): boolean {
    const rows = (body.components ?? []) as { components: { options?: { label: string }[] }[] }[];
    const options = rows.flatMap((row) => row.components.map((each) => each.options ?? []));
    return (
      String(body.content ?? "").length > 2000 ||
      options.some((each) => each.length > 25 || each.some(({ label }) => label.length > 100))
    );
  }

  const invalid: Answer = { status: 400, json: { message: "Invalid Form Body", code: 50035 } };

  const send = (
    channelId: string,
    body: Record<string, unknown>,
    more: Partial<FakeMessage> = {},
  ): Answer => {
    if (!channels.has(channelId)) return missing("Channel");
    if (tooMuch(body)) return invalid;
    const content = String(body.content ?? "");
    const message = keep(channelId, content, {
      flags: Number(body.flags ?? 0),
      components: (body.components as unknown[] | undefined) ?? [],
      mentions: mentioned(content, body.allowed_mentions),
      ...more,
    });
    return { status: 200, json: message };
  };

  const threadsOf = (wanted: (thread: FakeChannel) => boolean): FakeChannel[] =>
    [...channels.values()].filter((channel) => channel.type === 11 && wanted(channel));

  const routes: Route[] = [
    [
      "GET",
      /^\/gateway\/bot$/,
      () => ({
        status: 200,
        json: {
          url: gateway,
          shards: 1,
          session_start_limit: { total: 1000, remaining: 999, reset_after: 0, max_concurrency: 1 },
        },
      }),
    ],
    ["GET", /^\/users\/@me$/, () => ({ status: 200, json: bot })],
    [
      "GET",
      /^\/applications\/@me$/,
      () => ({ status: 200, json: { id: applicationId, name: "bumbo-test", flags: 0 } }),
    ],
    ["GET", /^\/users\/@me\/guilds$/, () => ({ status: 200, json: [...guilds.values()] })],
    [
      "GET",
      /^\/guilds\/(\d+)\/channels$/,
      ([guildId]) => ({
        status: 200,
        json: [...channels.values()].filter(
          (channel) => channel.guild_id === guildId && channel.type === 0,
        ),
      }),
    ],
    [
      "GET",
      /^\/guilds\/(\d+)\/threads\/active$/,
      ([guildId]) => ({
        status: 200,
        json: {
          threads: threadsOf(
            (thread) => thread.guild_id === guildId && !thread.thread_metadata?.archived,
          ),
          members: [],
        },
      }),
    ],
    [
      "GET",
      /^\/channels\/(\d+)\/threads\/archived\/public$/,
      ([channelId], query) => {
        const before = query.get("before") ?? "9999";
        const older = threadsOf(
          (thread) =>
            thread.parent_id === channelId &&
            thread.thread_metadata?.archived === true &&
            thread.thread_metadata.archive_timestamp < before,
        ).sort((a, b) =>
          (b.thread_metadata?.archive_timestamp ?? "").localeCompare(
            a.thread_metadata?.archive_timestamp ?? "",
          ),
        );
        return {
          status: 200,
          json: {
            threads: older.slice(0, fake.archivedPage),
            members: [],
            has_more: older.length > fake.archivedPage,
          },
        };
      },
    ],
    [
      "GET",
      /^\/channels\/(\d+)\/messages$/,
      ([channelId], query) => {
        const list = messages.get(channelId as string);
        if (!list) return missing("Channel");
        const before = query.get("before");
        const limit = Number(query.get("limit") ?? 50);
        const older = list.filter((message) => !before || BigInt(message.id) < BigInt(before));
        return { status: 200, json: older.reverse().slice(0, limit) };
      },
    ],
    [
      "GET",
      /^\/channels\/(\d+)\/messages\/(\d+)$/,
      ([channelId, messageId]) => {
        const found = messages.get(channelId as string)?.find((each) => each.id === messageId);
        return found ? { status: 200, json: found } : missing("Message");
      },
    ],
    [
      "POST",
      /^\/channels\/(\d+)\/messages$/,
      ([channelId], _, body) => send(channelId as string, body),
    ],
    [
      "PATCH",
      /^\/channels\/(\d+)\/messages\/(\d+)$/,
      ([channelId, messageId], _, body) => {
        const found = messages.get(channelId as string)?.find((each) => each.id === messageId);
        if (!found) return missing("Message");
        if (tooMuch(body)) return invalid;
        if (typeof body.content === "string") {
          found.content = body.content;
          found.mentions = mentioned(body.content, body.allowed_mentions);
        }
        if (body.components) found.components = body.components as unknown[];
        if (typeof body.flags === "number") found.flags = body.flags;
        found.edited_timestamp = nextTime();
        return { status: 200, json: found };
      },
    ],
    [
      "DELETE",
      /^\/channels\/(\d+)\/messages\/(\d+)$/,
      ([channelId, messageId]) => {
        const list = messages.get(channelId as string);
        const at = list?.findIndex((each) => each.id === messageId) ?? -1;
        if (!list || at < 0) return missing("Message");
        list.splice(at, 1);
        return { status: 204 };
      },
    ],
    [
      "POST",
      /^\/channels\/(\d+)\/messages\/(\d+)\/threads$/,
      ([channelId, messageId], _, body) => {
        const found = messages.get(channelId as string)?.find((each) => each.id === messageId);
        if (!found) return missing("Message");
        if (found.thread) {
          const message = "A thread has already been created for this message";
          return { status: 400, json: { message, code: 160004 } };
        }
        return {
          status: 201,
          json: startThread(channelId as string, found.id, String(body.name), bot, false),
        };
      },
    ],
    [
      "POST",
      /^\/channels\/(\d+)\/typing$/,
      ([channelId]) => (channels.has(channelId as string) ? { status: 204 } : missing("Channel")),
    ],
    [
      "DELETE",
      /^\/channels\/(\d+)$/,
      ([channelId]) => {
        const channel = channels.get(channelId as string);
        if (!channel) return missing("Channel");
        channels.delete(channel.id);
        messages.delete(channel.id);
        for (const message of messages.get(channel.parent_id ?? "") ?? []) {
          if (message.thread?.id === channel.id) delete message.thread;
        }
        return { status: 200, json: channel };
      },
    ],
    [
      "GET",
      /^\/applications\/(\d+)\/guilds\/(\d+)\/commands$/,
      ([, guildId]) => ({ status: 200, json: commands.get(guildId as string) ?? [] }),
    ],
    [
      "PUT",
      /^\/applications\/(\d+)\/guilds\/(\d+)\/commands$/,
      ([application, guildId], _, body) => {
        const set = (body as unknown as Record<string, unknown>[]).map((command) => ({
          id: nextId(),
          application_id: application,
          guild_id: guildId,
          version: nextId(),
          type: 1,
          ...command,
        }));
        commands.set(guildId as string, set);
        return { status: 200, json: set };
      },
    ],
    // An interaction's answers carry no token of the bot's: the interaction's own is in the path.
    ["POST", /^\/interactions\/(\d+)\/([\w-]+)\/callback$/, () => ({ status: 204 })],
    [
      "PATCH",
      /^\/webhooks\/(\d+)\/([\w-]+)\/messages\/@original$/,
      (_, __, body) => ({ status: 200, json: answered(body) }),
    ],
    [
      "POST",
      /^\/webhooks\/(\d+)\/([\w-]+)$/,
      (_, __, body) => ({ status: 200, json: answered(body) }),
    ],
  ];

  // An answer to an interaction is a message of the bot's, but in no channel this fake keeps.
  const answered = (body: Record<string, unknown>): FakeMessage => ({
    id: nextId(),
    channel_id: "0",
    author: bot,
    content: String(body.content ?? ""),
    timestamp: nextTime(),
    edited_timestamp: null,
    tts: false,
    mention_everyone: false,
    mentions: [],
    mention_roles: [],
    attachments: [],
    embeds: [],
    pinned: false,
    type: 0,
    flags: Number(body.flags ?? 0),
    components: [],
  });

  function answer(response: ServerResponse, { status, json, headers }: Answer): void {
    if (json === undefined) return void response.writeHead(status, headers).end();
    response.writeHead(status, { "content-type": "application/json", ...headers });
    response.end(JSON.stringify(json));
  }

  async function serve(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString("utf8");
    const url = new URL(request.url ?? "/", "http://fake");
    const method = request.method ?? "GET";
    const whole = decodeURIComponent(url.pathname);
    const path = whole.startsWith(VERSION) ? whole.slice(VERSION.length) : whole;
    const body = text ? (JSON.parse(text) as Record<string, unknown>) : undefined;
    requests.push({ method, path: path + url.search, body });

    const slow = slowed.find((each) => each.method === method && each.path.test(path));
    if (slow) await new Promise((resolve) => setTimeout(resolve, slow.ms));
    await holds.find((each) => each.method === method && each.path.test(path))?.released;

    const failure = failures.find(
      (each) => each.left > 0 && each.method === method && each.path.test(path),
    );
    if (failure) {
      failure.left -= 1;
      failure.hits += 1;
      if (failure.how === "drop") return void request.socket.destroy();
      if (failure.how === 429) {
        return answer(response, {
          status: 429,
          json: { message: "You are being rate limited.", retry_after: 0.05, global: false },
          headers: { "retry-after": "0.05" },
        });
      }
      return answer(response, {
        status: failure.how,
        json: { message: `${failure.how}: made to fail`, code: 0 },
      });
    }

    const own = /^\/(interactions|webhooks)\//.test(path);
    if (!own && request.headers.authorization !== `Bot ${token}`) {
      return answer(response, { status: 401, json: { message: "401: Unauthorized", code: 0 } });
    }
    for (const [routeMethod, pattern, handle] of routes) {
      const match = routeMethod === method ? pattern.exec(path) : null;
      if (match) return answer(response, handle(match.slice(1), url.searchParams, body ?? {}));
    }
    answer(response, { status: 404, json: { message: "404: Not Found", code: 0 } });
  }

  // The gateway: a WebSocket server by hand, since the project has no such library of its own.
  function frame(opcode: number, payload: Buffer): Buffer {
    const length = payload.length;
    let head: Buffer;
    if (length < 126) {
      head = Buffer.from([0x80 | opcode, length]);
    } else if (length < 65_536) {
      head = Buffer.alloc(4);
      head[0] = 0x80 | opcode;
      head[1] = 126;
      head.writeUInt16BE(length, 2);
    } else {
      head = Buffer.alloc(10);
      head[0] = 0x80 | opcode;
      head[1] = 127;
      head.writeBigUInt64BE(BigInt(length), 2);
    }
    return Buffer.concat([head, payload]);
  }

  const tell = (socket: Duplex, payload: unknown): void => {
    if (!socket.destroyed && socket.writable)
      socket.write(frame(1, Buffer.from(JSON.stringify(payload))));
  };

  function hangUp(socket: Duplex, code: number): void {
    const close = Buffer.alloc(2);
    close.writeUInt16BE(code);
    listening.delete(socket);
    socket.write(frame(8, close));
    socket.end();
  }

  function event(type: string, data: unknown): { s: number } {
    sequence += 1;
    return { op: 0, t: type, s: sequence, d: data } as { s: number };
  }

  function hear(
    socket: Duplex,
    payload: { op: number; d?: { token?: string; seq?: number } },
  ): void {
    if (payload.op === 1) return void tell(socket, { op: 11 });
    if (payload.op !== 2 && payload.op !== 6) return;
    if (payload.d?.token !== token) return void hangUp(socket, 4004);
    if (payload.op === 6) {
      if (!fake.resumes) return void tell(socket, { op: 9, d: false });
      const seen = payload.d.seq ?? 0;
      for (const missed of events.filter(({ s }) => s > seen)) tell(socket, missed);
      listening.add(socket);
      return void tell(socket, event("RESUMED", {}));
    }
    tell(
      socket,
      event("READY", {
        v: 10,
        user: bot,
        guilds: [...guilds.keys()].map((id) => ({ id, unavailable: true })),
        session_id: "made-up-session",
        resume_gateway_url: gateway,
        application: { id: applicationId, flags: 0 },
      }),
    );
    listening.add(socket);
    fake.loggedIn();
    for (const guild of guilds.values()) {
      const inGuild = [...channels.values()].filter((channel) => channel.guild_id === guild.id);
      tell(
        socket,
        event("GUILD_CREATE", {
          ...guild,
          owner_id: someone.id,
          unavailable: false,
          member_count: 2,
          joined_at: "2026-11-01T00:00:00.000Z",
          large: false,
          roles: [],
          emojis: [],
          stickers: [],
          members: [],
          presences: [],
          voice_states: [],
          stage_instances: [],
          guild_scheduled_events: [],
          channels: inGuild.filter((channel) => channel.type === 0),
          threads: inGuild.filter((channel) => channel.type === 11),
        }),
      );
    }
  }

  function upgrade(request: IncomingMessage, socket: Duplex): void {
    const accept = createHash("sha1")
      .update(`${request.headers["sec-websocket-key"]}${WEBSOCKET_GUID}`)
      .digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    connections += 1;
    sockets.add(socket);
    const gone = () => {
      sockets.delete(socket);
      listening.delete(socket);
    };
    socket.on("close", gone);
    socket.on("error", gone);

    let pending = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      // A client's frame: two bytes, a longer length if any, four bytes of mask, the payload.
      while (pending.length >= 2) {
        const opcode = (pending[0] as number) & 0x0f;
        let length = (pending[1] as number) & 0x7f;
        let offset = 2;
        if (length === 126) {
          if (pending.length < 4) return;
          length = pending.readUInt16BE(2);
          offset = 4;
        } else if (length === 127) {
          if (pending.length < 10) return;
          length = Number(pending.readBigUInt64BE(2));
          offset = 10;
        }
        if (pending.length < offset + 4 + length) return;
        const mask = pending.subarray(offset, offset + 4);
        const payload = Buffer.from(pending.subarray(offset + 4, offset + 4 + length));
        for (let at = 0; at < payload.length; at += 1) {
          payload[at] = (payload[at] as number) ^ (mask[at % 4] as number);
        }
        pending = pending.subarray(offset + 4 + length);
        if (opcode === 8) {
          socket.write(frame(8, payload.subarray(0, 2)));
          return void socket.end();
        }
        if (opcode === 9) socket.write(frame(10, payload));
        if (opcode === 1) hear(socket, JSON.parse(payload.toString("utf8")));
      }
    });
    if (fake.greets) tell(socket, { op: 10, d: { heartbeat_interval: 45_000 } });
  }

  const server = createServer((request, response) => {
    serve(request, response).catch((error: Error) => {
      answer(response, { status: 500, json: { message: error.message, code: 0 } });
    });
  });
  server.on("upgrade", upgrade);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const gateway = `ws://127.0.0.1:${port}`;

  const fake: FakeDiscord = {
    api: `http://127.0.0.1:${port}/api`,
    token,
    applicationId,
    someone,
    requests,
    get connections() {
      return connections;
    },
    get open() {
      return sockets.size;
    },
    archivedPage: 50,
    greets: true,
    resumes: true,
    loggedIn: () => {},
    guild(name = "Bumbo") {
      const id = nextId();
      guilds.set(id, { id, name });
      return id;
    },
    channel(guildId, name) {
      return addChannel({ id: nextId(), guild_id: guildId, name, type: 0 }).id;
    },
    server() {
      const guildId = fake.guild();
      const made = Object.entries(CHANNEL_NAMES).map(([key, name]) => [
        key,
        fake.channel(guildId, name),
      ]);
      return { guildId, channels: Object.fromEntries(made) };
    },
    say(channelId, content, more = {}) {
      const extra = {
        ...(more.at && { timestamp: more.at }),
        ...(more.type && { type: more.type }),
      };
      return keep(channelId, content, extra, more.by).id;
    },
    thread(channelId, messageId, more = {}) {
      const name = more.name ?? "A made-up thread";
      const { by = bot, archived = false, at } = more;
      return startThread(channelId, messageId, name, by, archived, at).id;
    },
    remove(channelId, messageId) {
      const list = messages.get(channelId) ?? [];
      const found = list.findIndex((each) => each.id === messageId);
      if (found < 0) throw new Error(`The fake Discord has no message ${messageId}`);
      list.splice(found, 1);
    },
    messages: (channelId) => [...(messages.get(channelId) ?? [])],
    threads: () => threadsOf(() => true),
    commands: (guildId) => [...(commands.get(guildId) ?? [])],
    leaveCommand(guildId, name) {
      const left = { id: nextId(), application_id: applicationId, guild_id: guildId, name };
      commands.set(guildId, [...(commands.get(guildId) ?? []), left]);
    },
    slow(method, path, ms) {
      slowed.push({ method, path, ms });
    },
    hold(method, path) {
      let release = () => {};
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      holds.push({ method, path, released });
      return release;
    },
    fail(method, path, how, times = Number.POSITIVE_INFINITY) {
      const failure = { method, path, how, left: times, hits: 0 };
      failures.push(failure);
      return failure;
    },
    dispatch(type, data) {
      const payload = event(type, data);
      events.push(payload);
      for (const socket of listening) tell(socket, payload);
    },
    hangUp(code) {
      for (const socket of sockets) hangUp(socket, code);
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
  return fake;
}
