import { once } from "node:events";
import { type IncomingMessage, request } from "node:http";
import { text } from "node:stream/consumers";
import { expect, test, vi } from "vitest";
import { fakeDoor } from "../../src/door/fake.ts";
import { fakeHarness, type ToolResult } from "../../src/harness/fake.ts";
import type { ToolAccess } from "../../src/harness/port.ts";
import type { Origin } from "../../src/store/values.ts";
import { toolServer } from "../../src/tools/server.ts";
import { activity, addAt, say, start, texts } from "../support/bumbo.ts";
import { fakeClock } from "../support/clock.ts";
import { home } from "../support/daniel.ts";
import { read } from "../support/home.ts";

// 09:00 in Taipei.
const NINE = "2026-12-23T01:00:00Z";

/** Asks for the list of tools as an MCP client does, with or without a token. */
const ask = (url: string, token?: string) =>
  fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });

test("a call with no token, a wrong one or a finished turn's gets 401 and a line in #activity", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const dir = home();
  const harness = fakeHarness();
  const during: number[] = [];
  const names: string[] = [];
  let access: ToolAccess | undefined;
  harness.script(async ({ request }) => {
    access = request.tools;
    const { url, token } = request.tools;
    during.push((await ask(url)).status, (await ask(url, "0".repeat(token.length))).status);
    const served = await ask(url, token);
    during.push(served.status);
    const { result } = (await served.json()) as { result: { tools: { name: string }[] } };
    names.push(...result.tools.map(({ name }) => name));
    return "Asked.";
  });
  const { bumbo, door } = await start(dir, fakeClock(NINE), { harness });

  await say(door, "what can you do?");
  const after = access ? (await ask(access.url, access.token)).status : undefined;
  await bumbo.close();

  expect(access?.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
  expect(access?.token).toMatch(/^[0-9a-f]{64}$/);
  expect(during).toEqual([401, 401, 200]);
  expect(after).toBe(401);
  expect(names).toEqual([
    "todo_list",
    "todo_add",
    "todo_done",
    "todo_drop",
    "todo_keep",
    "todo_date",
    "home_index",
    "status",
  ]);
  // Three calls were refused: one line says so, and the next hour's would count the others.
  expect(activity(dir).filter(({ kind }) => kind === "tool-refused")).toHaveLength(1);
  expect(texts(door.posts("activity"))).toContain("Refused a tool call with no valid token.");
});

test("refused calls give one line an hour, however many there are", async () => {
  const dir = home();
  const harness = fakeHarness();
  let url = "";
  harness.script(async ({ request }) => {
    url = request.tools.url;
    return "Asked.";
  });
  const clock = fakeClock(NINE);
  const { bumbo, door } = await start(dir, clock, { harness });
  await say(door, "what can you do?");
  const refused = () => texts(door.posts("activity")).filter((line) => line.startsWith("Refused"));
  const call = async (count: number) => {
    for (let made = 0; made < count; made += 1) expect((await ask(url)).status).toBe(401);
  };
  const first = "Refused a tool call with no valid token.";

  await call(1);
  expect(refused()).toEqual([first]);
  await clock.advance(30 * 60_000);
  await call(49);
  expect(refused()).toEqual([first]);

  await clock.advance(30 * 60_000);

  const second = "Refused 49 more tool calls with no valid token in the last hour.";
  expect(refused()).toEqual([first, second]);

  // That line began an hour of its own.
  await call(1);
  expect(refused()).toEqual([first, second]);
  await clock.advance(60 * 60_000);
  const third = "Refused 1 more tool call with no valid token in the last hour.";
  expect(refused()).toEqual([first, second, third]);

  // And after an hour with none, the next is told at once.
  await clock.advance(2 * 60 * 60_000);
  await call(2);
  expect(refused()).toEqual([first, second, third, first]);

  await bumbo.close();
  expect(activity(dir).filter(({ kind }) => kind === "tool-refused")).toHaveLength(4);
});

test("a stop waits for the line of a refused call that is being posted", async () => {
  const harness = fakeHarness();
  let url = "";
  harness.script(async ({ request }) => {
    url = request.tools.url;
    return "Asked.";
  });
  const door = fakeDoor();
  const post = door.post;
  let answer = () => {};
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  door.post = async (channel, message) => {
    if (message.text.startsWith("Refused")) await held;
    return post(channel, message);
  };
  const { bumbo } = await start(home(), fakeClock(NINE), { harness, door });
  await say(door, "what can you do?");
  expect((await ask(url)).status).toBe(401);

  let closed = false;
  const closing = bumbo.close().then(() => {
    closed = true;
  });
  // Long enough for a stop that does not wait to be over.
  await new Promise((resolve) => setTimeout(resolve, 200));

  expect(closed).toBe(false);
  answer();
  await closing;
  expect(texts(door.posts("activity"))).toContain("Refused a tool call with no valid token.");
});

test("a call that arrives as its turn ends is refused and changes nothing", async () => {
  const server = await toolServer(async () => {});
  let runs = 0;
  const run = () => {
    runs += 1;
    return [];
  };
  const turn = server.open({
    tools: [{ name: "change", description: "change", input: {}, run }],
    taint: () => {},
  });
  // The server admits the call by its headers, and is asked to say so before the body is sent.
  const asked = request(turn.access.url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${turn.access.token}`,
      expect: "100-continue",
    },
  });
  await once(asked, "continue");

  turn.end();
  const call = { name: "change", arguments: {} };
  asked.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: call }));
  const [response] = (await once(asked, "response")) as [IncomingMessage];
  const answer = await text(response);
  await server.close();

  expect(answer).toContain("The turn has ended.");
  expect(runs).toBe(0);
});

test("each turn has a token of its own", async () => {
  const harness = fakeHarness();
  const tokens: string[] = [];
  const script = ({ request }: { request: { tools: ToolAccess } }) => {
    tokens.push(request.tools.token);
    return "Yes.";
  };
  harness.script(script, script);
  const { door } = await start(home(), fakeClock(NINE), { harness });

  await say(door, "one");
  await say(door, "two");

  expect(new Set(tokens).size).toBe(2);
});

test("the tools act on the to-do and say the origin of each text", async () => {
  const dir = home();
  addAt(dir, "2026-12-22T01:00:00Z", ["seed 1", "seed 2", "seed 3", "seed 4"]);
  const harness = fakeHarness();
  const results: Record<string, ToolResult> = {};
  harness.script(async ({ call }) => {
    results.status = await call("status");
    results.drop = await call("todo_drop", { numbers: [2, 9] });
    results.keep = await call("todo_keep", { numbers: [3] });
    results.date = await call("todo_date", { number: 4, day: "2026-12-29" });
    results.list = await call("todo_list");
    results.index = await call("home_index");
    results.tooMany = await call("todo_add", { texts: Array(21).fill("twine") });
    return "Done.";
  });
  const { door } = await start(dir, fakeClock(NINE), { harness });

  const thread = await say(door, "tidy up");

  const parts = (name: string) => JSON.parse(results[name]?.text ?? "null") as unknown;
  const code = (text: string) => ({ origin: "code", text });
  const daniels = (text: string) => ({ origin: "daniel", text });
  expect(parts("status")).toEqual([
    code("Day: 2026-12-23"),
    code("Open items: 4"),
    code("The oldest open item:"),
    daniels("1. seed 1 (open since 2026-12-22)"),
    code("Open cards: 0"),
    code("Last self-check: passed (opencode)"),
  ]);
  // A changed item is said with the words Daniel wrote it in.
  expect(parts("drop")).toEqual([daniels("dropped 2. seed 2"), code("Nothing open under 9.")]);
  expect(parts("list")).toEqual([
    code("The to-do of 2026-12-23, 4 items."),
    daniels("1. seed 1 (open since 2026-12-22)"),
    daniels("3. seed 3 (open since 2026-12-22)"),
    daniels("4. seed 4 (put away until 2026-12-29)"),
    daniels("2. seed 2 (dropped)"),
  ]);
  expect(parts("index")).toEqual([code(read(dir, "INDEX.md"))]);
  expect(results.tooMany?.isError).toBe(true);
  expect(read(dir, "todo/2026-12-23.md")).not.toContain("twine");
  expect(texts(door.replies(thread))).toEqual([
    "Done.\n\nChanges: dropped 2. seed 2; kept 3. seed 3; dated 4. seed 4 → Tue 29 Dec",
  ]);
  expect(door.posts("brief")[0]?.text).not.toContain("seed 2");
});

test("a turn is tainted as it is handed outside text, and not by Daniel's or code's", async () => {
  let taints = 0;
  const server = await toolServer(async () => {});
  const tool = (name: string, origin: Origin) => ({
    name,
    description: name,
    input: {},
    run: () => [{ origin, text: "Read https://example.com" }],
  });
  const turn = server.open({
    tools: [tool("mine", "daniel"), tool("ours", "code"), tool("mail", "outside")],
    taint: () => {
      taints += 1;
    },
  });
  const harness = fakeHarness();
  const seen: number[] = [];
  harness.script(async ({ call }) => {
    for (const name of ["mine", "ours", "mail"]) {
      await call(name);
      seen.push(taints);
    }
    return "Read.";
  });

  await harness.runJob({ instructions: "", message: "", tools: turn.access, timeoutMs: 5000 });
  turn.end();
  await server.close();

  expect(seen).toEqual([0, 0, 1]);
});
