import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { fetchOpencode, opencodePin } from "../../scripts/fetch-opencode.ts";
import { fakeDoor } from "../../src/door/fake.ts";
import { startBumbo } from "../../src/engine/bumbo.ts";
import { type OpencodePaths, opencodeHarness } from "../../src/harness/opencode/opencode.ts";
import { openHome } from "../../src/home/home.ts";
import type { ProcessGroups } from "../../src/host/port.ts";
import { thisHost } from "../../src/host/this-host.ts";
import { harnessContract } from "../contract/harness.ts";
import { answeringChecks, say, texts } from "../support/bumbo.ts";
import { fakeClock } from "../support/clock.ts";
import { DANIEL } from "../support/daniel.ts";
import { notedGroups, oneProgram } from "../support/groups.ts";
import { emptyDir, freshHome } from "../support/home.ts";
import { answeringLate } from "../support/late-server.ts";
import { scriptedOpencode } from "../support/opencode.ts";
import { toolTurn } from "../support/turn.ts";
import { fakeUnits } from "../support/updates.ts";

// Many tests here start the real OpenCode, some of them more than once, and a turn may take 60 seconds.
vi.setConfig({ testTimeout: 120_000 });

harnessContract("OpenCode", scriptedOpencode);

/** What is said of a model without a route, beside the log's words. */
const NO_ROUTE =
  "OpenCode has no connection for the model, or does not know it; name another as " +
  "model.opencode in settings/bumbo.json and restart Bumbo, or switch with /harness set";

/** The processes this one has started, and those they have: no other process is looked into. */
function descendants(pid = process.pid): number[] {
  try {
    return readdirSync(`/proc/${pid}/task`)
      .flatMap((task) => readFileSync(`/proc/${pid}/task/${task}/children`, "utf8").split(" "))
      .filter(Boolean)
      .flatMap((child) => [Number(child), ...descendants(Number(child))]);
  } catch {
    // Gone by now.
    return [];
  }
}

/** A process's argument list, empty once it has ended. */
function argv(pid: number): string[] {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean);
  } catch {
    return [];
  }
}

const mode = (path: string) => statSync(path).mode & 0o777;

describe("the OpenCode adapter", () => {
  let opencode: Awaited<ReturnType<typeof scriptedOpencode>>;

  beforeEach(async () => {
    opencode = await scriptedOpencode();
  });

  afterEach(async () => {
    await opencode.close();
  });

  const job = async (message: string, timeoutMs = 60_000) => ({
    instructions: "You are Bumbo.",
    message,
    tools: (await toolTurn()).access,
    timeoutMs,
  });

  test("keeps the message, the instructions and the token out of every argument list", async () => {
    let argvs: string[][] = [];
    let files: [string, number][] = [];
    const { access: tools } = await toolTurn({
      changed: () => {
        argvs = descendants().map(argv);
        const { turns } = opencode.paths;
        files = readdirSync(turns, { recursive: true, encoding: "utf8" }).map((name) => [
          name.replace(/^[^/]+/, "<turn>"),
          mode(join(turns, name)),
        ]);
      },
    });
    opencode.script({ calls: [{ tool: "todo_add", args: { texts: ["twine"] } }], reply: "Added." });

    await opencode.harness.runJob({
      instructions: "You are Bumbo, as instructions-marker says.",
      message: "add twine, as message-marker says",
      tools,
      timeoutMs: 60_000,
    });

    // `opencode run`, and the private server it starts.
    expect(argvs.length).toBeGreaterThanOrEqual(2);
    expect(argvs.flat().join(" ")).not.toMatch(/instructions-marker|message-marker/);
    expect(argvs.flat().join(" ")).not.toContain(tools.token);
    const asked = opencode.model.requests[0]?.messages ?? [];
    expect(asked[0]?.text).toContain("instructions-marker");
    expect(asked.at(-1)?.text).toContain("message-marker");
    expect(files).toContainEqual(["<turn>", 0o700]);
    expect(files).toContainEqual(["<turn>/opencode.jsonc", 0o600]);
    expect(readdirSync(opencode.paths.turns)).toEqual([]);
    // What OpenCode writes of its own lands in the test's directories.
    expect(existsSync(join(process.env.XDG_DATA_HOME ?? "", "opencode"))).toBe(true);
  });

  const allowAll = [{ action: "*", resource: "*", effect: "allow" }];

  test.each([
    ["OPENCODE_CONFIG_CONTENT", JSON.stringify({ agents: { bumbo: { permissions: allowAll } } })],
    ["OPENCODE_DISABLE_PROJECT_CONFIG", "1"],
  ])("keeps the turn's own configuration whatever %s says", async (name, value) => {
    vi.stubEnv(name, value);
    opencode.script({ reply: "These." });
    const { access: tools, names } = await toolTurn();

    await opencode.harness.runJob({ ...(await job("List your tools.")), tools });

    expect(opencode.offered().sort()).toEqual(names.sort());
  });

  // Longer than the two seconds OpenCode itself waits for a tool server.
  const LATE_MS = 3_000;

  test("leaves no process of a turn that takes too long", async () => {
    opencode.script({});
    // A turn waits at most a quarter of its time for its tools, here 10 s: late ones still come. The
    // rest is for a start that is slow, as when the whole suite runs beside this.
    const request = await job("hello", 40_000);

    const answer = opencode.harness.runJob({
      ...request,
      tools: await answeringLate(request.tools, LATE_MS),
    });
    const timedOut = expect(answer).rejects.toMatchObject({ kind: "timeout" });

    let started: number[] = [];
    await expect
      .poll(
        () => {
          started = descendants();
          return started.length;
        },
        { timeout: 25_000 },
      )
      .toBeGreaterThanOrEqual(2);
    await timedOut;
    // It was the model the turn waited on, which never answers.
    expect(opencode.model.requests).toHaveLength(1);
    // A second is not always enough for them to go when the whole suite runs beside this.
    await expect.poll(() => started.flatMap(argv), { timeout: 8_000 }).toEqual([]);
    expect(readdirSync(opencode.paths.turns)).toEqual([]);
  }, 90_000);

  const talk = async (message: string, resume?: string) => ({
    ...(await job(message)),
    conversationId: "thread-1",
    resume,
  });

  test("asks the model only once it has the tools of a server that answers late", async () => {
    const { access, names } = await toolTurn();
    opencode.script({ reply: "These." });

    await opencode.harness.runJob({
      ...(await job("List your tools.")),
      tools: await answeringLate(access, LATE_MS),
    });

    expect(opencode.model.requests).toHaveLength(1);
    expect(opencode.offered().sort()).toEqual(names.sort());
  });

  test("waits for a late server's tools in a resumed turn too", async () => {
    const { access, names } = await toolTurn();
    opencode.script({ reply: "Noted." }, { reply: "These." });
    const first = await opencode.harness.continueConversation(await talk("remember twine"));

    await opencode.harness.continueConversation({
      ...(await talk("List your tools.", first.resume)),
      tools: await answeringLate(access, LATE_MS),
    });

    expect(opencode.model.requests).toHaveLength(2);
    expect(opencode.offered().sort()).toEqual(names.sort());
    // Two turns of the real binary, of which one waits.
  }, 60_000);

  test("fails within its limit, the model never asked, when the tool server never answers", async () => {
    // A quarter of it is the wait. The rest is for OpenCode to start, slowly beside the whole suite.
    const request = await job("List your tools.", 60_000);

    const answer = opencode.harness.runJob({
      ...request,
      tools: await answeringLate(request.tools, Number.POSITIVE_INFINITY),
    });

    await expect(answer).rejects.toMatchObject({
      kind: "unavailable",
      message: "OpenCode: Bumbo's tools did not come within 15 s",
    });
    expect(opencode.model.requests).toEqual([]);
  });

  test("fails with the reason, the model never asked, when the tool server refuses", async () => {
    const request = await job("List your tools.");

    const answer = opencode.harness.runJob({
      ...request,
      tools: { ...request.tools, token: "not-the-turn's" },
    });

    await expect(answer).rejects.toMatchObject({
      kind: "unavailable",
      message: expect.stringMatching(/^OpenCode: Bumbo's tools did not come: ./),
    });
    expect(opencode.model.requests).toEqual([]);
  });

  test("gives a resumed turn what was said before, and this turn's instructions and tools", async () => {
    opencode.script({ reply: "Noted." });
    const first = await opencode.harness.continueConversation(await talk("remember twine"));
    const { home, access } = await toolTurn();
    opencode.script({ calls: [{ tool: "todo_add", args: { texts: ["twine"] } }], reply: "Added." });

    await opencode.harness.continueConversation({
      ...(await talk("add it", first.resume)),
      instructions: "You are Bumbo, as later-marker says.",
      tools: access,
    });

    const asked = opencode.model.requests.at(-1)?.messages.map(({ text }) => text) ?? [];
    expect(asked[0]).toContain("later-marker");
    expect(asked.join("\n")).toContain("remember twine");
    expect(home.read("todo/2026-12-23.md")).toContain("1. twine");
    expect(readdirSync(opencode.paths.turns)).toEqual([]);
  });

  test("answers expired for a session begun outside the turns directory", async () => {
    opencode.script({ reply: "Noted." });
    const first = await opencode.harness.continueConversation(await talk("remember twine"));
    const moved = { ...opencode.paths, turns: join(opencode.paths.turns, "../moved") };
    // There, so that only where the session began can expire it.
    mkdirSync(moved.turns);
    const harness = opencodeHarness(moved)(opencode.settings);

    const answer = harness.continueConversation(await talk("what was it?", first.resume));

    await expect(answer).rejects.toMatchObject({ kind: "expired" });
  });

  test("keeps a week's sessions in that week's database, and in no other week's", async () => {
    // A Friday whose ISO week is still the last one of the year before.
    let now = new Date("2027-01-01T12:00:00Z");
    const harness = opencodeHarness(opencode.paths, () => now)(opencode.settings);
    opencode.script({ reply: "Noted." });

    const first = await harness.continueConversation(await talk("hello"));

    expect(readdirSync(opencode.paths.databases)).toContain("opencode-2026-W53.db");
    now = new Date("2027-01-04T12:00:00Z");
    await expect(
      harness.continueConversation(await talk("hello", first.resume)),
    ).rejects.toMatchObject({
      kind: "expired",
    });
  });

  // The provider Bumbo ships with, for which nothing on the host has made a connection in OpenCode.
  // Its two turns each make a new database, which takes a busy machine most of a minute.
  test.each([
    ["claude-agent/sonnet", { model: "sonnet" }],
    ["claude-agent/sonnet#high", { model: "sonnet", effort: "high" }],
  ])(
    "reaches the Claude login on a fresh home, and again in a new week's database: %s",
    async (model, started) => {
      const claude = join(emptyDir(), "claude");
      const stub = join(import.meta.dirname, "../support/stub-agent-claude.ts");
      writeFileSync(claude, `#!/bin/sh\nexec '${process.execPath}' '${stub}' "$@"\n`, {
        mode: 0o755,
      });
      const { settings } = openHome(freshHome({ model: { opencode: model } }));
      let now = new Date("2027-01-01T12:00:00Z");
      const harness = opencodeHarness({ ...opencode.paths, claude }, () => now)(settings);
      const { access: tools, names } = await toolTurn();
      const request = {
        instructions: "You are Bumbo.",
        message: "hello",
        tools,
        timeoutMs: 120_000,
      };
      const said = () =>
        harness.runJob(request).then(
          ({ text }) => JSON.parse(text),
          (error: Error) => error.message,
        );

      const fresh = await said();
      now = new Date("2027-01-04T12:00:00Z");
      const nextWeek = await said();

      const all = {
        ...started,
        tools: expect.arrayContaining(names.map((name) => `bumbo_${name}`)),
      };
      expect([fresh, nextWeek]).toEqual([all, all]);
      expect(readdirSync(opencode.paths.databases)).toEqual(
        expect.arrayContaining(["opencode-2026-W53.db", "opencode-2027-W01.db"]),
      );
    },
    300_000,
  );

  test.each([
    ["it does not know", "scripted/unknown"],
    ["of a provider without a connection", "openai/gpt-5"],
  ])("a model %s has no route, and the words say what to do about it", async (_case, model) => {
    vi.stubEnv("OPENAI_API_KEY", undefined);
    const { settings } = openHome(freshHome({ model: { opencode: model } }));
    const { access: tools } = await toolTurn();

    await expect(
      opencodeHarness(opencode.paths)(settings).runJob({
        instructions: "You are Bumbo.",
        message: "hello",
        tools,
        timeoutMs: 60_000,
      }),
    ).rejects.toMatchObject({
      kind: "unavailable",
      message: `OpenCode: provider.no-route: Model unavailable: ${model}`,
      plain: NO_ROUTE,
    });
    expect(opencode.model.requests).toEqual([]);
  });

  test("has the engine replay a conversation whose database is gone", async () => {
    const door = fakeDoor();
    const bumbo = await startBumbo({
      homeDir: freshHome({ danielUserId: DANIEL, model: { opencode: "scripted/model" } }),
      checkIds: () => {},
      door: () => door,
      harnessFactory: answeringChecks(opencodeHarness(opencode.paths)),
      sessions: { claudeCode: emptyDir(), opencode: opencode.paths.databases },
      state: emptyDir(),
      // A checkout, which no update is begun on, and a GitHub that has published nothing.
      current: join(emptyDir(), "current"),
      service: fakeUnits().service,
      github: () => ({
        latest: async () => undefined,
        commitOf: async () => undefined,
        files: async () => new Map(),
      }),
      host: { installFiles: [], fault: () => undefined },
      clock: fakeClock("2026-12-23T01:00:00Z"),
    });
    onTestFinished(() => bumbo.close());
    opencode.script({ reply: "Noted." }, { reply: "Twine." });
    const thread = await say(door, "remember twine");

    rmSync(opencode.paths.databases, { recursive: true });
    await say(door, "what was it?", thread);

    expect(texts(door.replies(thread)).at(-1)).toBe("Twine.");
    expect(opencode.model.requests.at(-1)?.messages.at(-1)?.text).toContain("remember twine");
    door.check();
  });
});

describe("what OpenCode is given", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test("the turn's token, and not the service's Discord token", async () => {
    const dir = emptyDir();
    // A stand-in `opencode` that writes down the two tokens it was given, each or `none`.
    writeFileSync(
      join(dir, "opencode"),
      `#!/bin/sh\ncat > /dev/null\nprintf '%s %s' "\${BUMBO_SESSION_TOKEN-none}" "\${DISCORD_TOKEN-none}" > '${join(dir, "given")}'\n`,
      { mode: 0o755 },
    );
    vi.stubEnv("DISCORD_TOKEN", "made-up");
    const harness = opencodeHarness({
      binary: join(dir, "opencode"),
      claude: join(dir, "claude"),
      turns: join(dir, "turns"),
      databases: join(dir, "databases"),
      secrets: ["DISCORD_TOKEN"],
    })(openHome(freshHome()).settings);

    const answer = harness.runJob({
      instructions: "You are Bumbo.",
      message: "hello",
      tools: { url: "http://127.0.0.1:9/mcp", token: "the-turn's" },
      timeoutMs: 60_000,
    });

    // The stand-in says nothing, which is no answer.
    await expect(answer).rejects.toMatchObject({ kind: "bad-output" });
    expect(readFileSync(join(dir, "given"), "utf8")).toBe("the-turn's none");
  });
});

describe("what OpenCode's answer means", () => {
  /**
   * A stand-in `opencode` that says the given lines and ends with `code`. With `waited` it leaves
   * the file the plugin does once the tools are there.
   */
  function saying(lines: (object | string)[], code = 0, waited = false): OpencodePaths {
    const dir = emptyDir();
    const said = lines.map((line) => (typeof line === "string" ? line : JSON.stringify(line)));
    writeFileSync(join(dir, "said"), said.map((line) => `${line}\n`).join(""));
    writeFileSync(
      join(dir, "opencode"),
      `#!/bin/sh\ncat > /dev/null\n${waited ? ": > tools-wait\n" : ""}cat '${join(dir, "said")}'\nexit ${code}\n`,
      { mode: 0o755 },
    );
    return {
      binary: join(dir, "opencode"),
      claude: join(dir, "claude"),
      turns: join(dir, "turns"),
      databases: join(dir, "databases"),
      secrets: [],
    };
  }

  const ask = (paths: OpencodePaths, groups?: ProcessGroups) =>
    opencodeHarness(
      paths,
      undefined,
      groups,
    )(openHome(freshHome()).settings).runJob({
      instructions: "You are Bumbo.",
      message: "hello",
      tools: { url: "http://127.0.0.1:9/mcp", token: "made-up" },
      timeoutMs: 60_000,
    });

  const failed = (type: string, message = "no") =>
    saying([{ type: "error", sessionID: "ses_1", error: { type, message } }], 1);
  const part = (messageID: string, text: string) => ({
    type: "text",
    sessionID: "ses_1",
    part: { type: "text", messageID, text },
  });

  test("the host's process groups are told of a turn's as it starts and as it ends", async () => {
    const groups = notedGroups();

    await ask(saying([part("msg_1", "Added.")], 0, true), groups);

    expect(groups.told).toEqual(oneProgram(groups));
  });

  test("the reply is the words of the last message that has any", async () => {
    const lines = [
      part("msg_1", "Let me add it."),
      part("msg_2", "Added."),
      part("msg_2", "Anything else?"),
      { type: "step_finish", sessionID: "ses_1", part: { reason: "stop" } },
    ];

    const answer = await ask(saying(lines, 0, true));

    expect(answer).toEqual({ text: "Added.\n\nAnything else?", resume: "ses_1" });
  });

  // OpenCode only logs a plugin it cannot load, and then asks the model without the wait.
  test("a reply with no word of the wait for the tools is unavailable", async () => {
    const paths = saying([part("msg_1", "Added.")]);

    await expect(ask(paths)).rejects.toMatchObject({
      kind: "unavailable",
      message: "OpenCode answered without waiting for Bumbo's tools.",
    });
  });

  test.each([
    ["provider.auth", "refused"],
    ["provider.quota", "refused"],
    ["provider.rate-limit", "refused"],
    ["provider.content-filter", "refused"],
    ["provider.invalid-output", "bad-output"],
    ["provider.transport", "unavailable"],
    ["provider.no-route", "unavailable"],
    ["unknown", "unavailable"],
  ])("a %s error is %s", async (type, kind) => {
    // The run left no word of the wait: its own error still comes first.
    const message = `OpenCode: ${type}: no`;

    await expect(ask(failed(type))).rejects.toMatchObject({ kind, message });
  });

  // OpenCode gives the first two the type of a model without a route, and neither is one.
  test.each([
    ["provider.no-route", "Variant unavailable for claude-agent/sonnet: high"],
    ["provider.no-route", "Cannot initialize claude-agent/sonnet: made up"],
    ["provider.transport", "Model unavailable: made up"],
  ])(
    "a %s error that says %s comes without the words for a model without a route",
    async (type, message) => {
      await expect(ask(failed(type, message))).rejects.toMatchObject({
        message: `OpenCode: ${type}: ${message}`,
        plain: undefined,
      });
    },
  );

  test.each([
    [
      "no words",
      "bad-output",
      "OpenCode gave no reply.",
      () => saying([{ type: "step_start", sessionID: "ses_1" }]),
    ],
    [
      "a line that is no event",
      "bad-output",
      "OpenCode printed a line that is no event.",
      () => saying(["Welcome!"]),
    ],
    ["a failing exit", "unavailable", "OpenCode exited with 1: ", () => saying([], 1)],
  ])("%s is %s", async (_case, kind, message, paths) => {
    await expect(ask(paths())).rejects.toMatchObject({ kind, message });
  });

  test("a binary that is not there is unavailable", async () => {
    const paths = saying([]);

    await expect(ask({ ...paths, binary: `${paths.binary}-gone` })).rejects.toMatchObject({
      kind: "unavailable",
    });
  });
});

/** A release download answering every request with `body`, and the paths asked for. */
async function releases(body: Buffer): Promise<{ url: string; asked: string[] }> {
  const asked: string[] = [];
  const server = createServer((request, response) => {
    asked.push(request.url ?? "");
    response.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, asked };
}

const sha = (body: Buffer) => createHash("sha256").update(body).digest("hex");

/** A pin of the made-up release whose download is `body`. */
const pinOf = (body: Buffer, archive = "opencode-made-up.tar.gz") => ({
  tag: "v9.9.9",
  archive,
  sha256: sha(body),
});

/** A zip file with one entry, `opencode`, that holds "a made-up binary" and may be run. */
const ZIP = Buffer.from(
  "UEsDBBQAAAAAAAAAIVwpFpoFEAAAABAAAAAIAAAAb3BlbmNvZGVhIG1hZGUtdXAgYmluYXJ5UEsBAhQDFAAAAAAAAAAhXCkWmgUQAAAAEAAAAAgAAAAAAAAAAAAAAO2BAAAAAG9wZW5jb2RlUEsFBgAAAAABAAEANgAAADYAAAAAAA==",
  "base64",
);

/** The name of a `tar` on this host that reads zip files too, as a Mac's own does. */
const zipReader = ["tar", "bsdtar"].find((name) => {
  const zip = join(emptyDir(), "release.zip");
  writeFileSync(zip, ZIP);
  return spawnSync(name, ["-tf", zip]).status === 0;
});

describe("fetching the pinned OpenCode", () => {
  test("refuses a download that is not the pinned one, naming both sums", async () => {
    const body = Buffer.from("not the release");
    const served = await releases(body);
    const pinned = "a".repeat(64);
    const into = join(emptyDir(), "opencode");

    const fetched = fetchOpencode({ ...pinOf(body), sha256: pinned }, into, served.url);

    await expect(fetched).rejects.toThrow(sha(body));
    await expect(fetched).rejects.toThrow(pinned);
    expect(served.asked).toEqual(["/v9.9.9/opencode-made-up.tar.gz"]);
    expect(existsSync(join(into, "opencode"))).toBe(false);
  });

  test("unpacks the pinned download and leaves it be the next time", async () => {
    const packed = emptyDir();
    writeFileSync(join(packed, "opencode"), "a made-up binary");
    execFileSync("tar", ["-czf", "release.tar.gz", "opencode"], { cwd: packed });
    const body = readFileSync(join(packed, "release.tar.gz"));
    const served = await releases(body);
    const pin = pinOf(body);
    const into = join(emptyDir(), "vendor", "opencode");

    const binary = await fetchOpencode(pin, into, served.url);
    await fetchOpencode(pin, into, served.url);

    expect(binary).toBe(join(into, "opencode"));
    expect(readFileSync(binary, "utf8")).toBe("a made-up binary");
    expect(served.asked).toHaveLength(1);
    expect(readdirSync(into).sort()).toEqual(["opencode", "opencode.sha256"]);
  });

  test("fetches again a binary that is no longer what was unpacked", async () => {
    const packed = emptyDir();
    writeFileSync(join(packed, "opencode"), "a made-up binary");
    execFileSync("tar", ["-czf", "release.tar.gz", "opencode"], { cwd: packed });
    const body = readFileSync(join(packed, "release.tar.gz"));
    const served = await releases(body);
    const pin = pinOf(body);
    const into = join(emptyDir(), "opencode");
    const binary = await fetchOpencode(pin, into, served.url);
    writeFileSync(binary, "changed where it lies");

    await fetchOpencode(pin, into, served.url);

    expect(readFileSync(binary, "utf8")).toBe("a made-up binary");
    expect(served.asked).toHaveLength(2);
  });

  test.skipIf(!zipReader)("unpacks a zip archive too, with a `tar` that reads one", async () => {
    // First on the PATH, as `tar`: the reader this host has may go by another name.
    const programs = emptyDir();
    const reader = execFileSync("sh", ["-c", `command -v ${zipReader}`], { encoding: "utf8" });
    symlinkSync(reader.trim(), join(programs, "tar"));
    vi.stubEnv("PATH", `${programs}:${process.env.PATH}`);
    const served = await releases(ZIP);
    const into = join(emptyDir(), "opencode");

    const binary = await fetchOpencode(pinOf(ZIP, "opencode-made-up.zip"), into, served.url);

    expect(readFileSync(binary, "utf8")).toBe("a made-up binary");
    expect(mode(binary) & 0o100).toBe(0o100);
    expect(served.asked).toEqual(["/v9.9.9/opencode-made-up.zip"]);
  });

  test.each([
    ["linux", "x64", "opencode-linux-x64.tar.gz", "sha256"],
    ["darwin", "arm64", "opencode-darwin-arm64.zip", "sha256-darwin-arm64"],
    // The baseline build runs on processors without AVX2 too.
    ["darwin", "x64", "opencode-darwin-x64-baseline.zip", "sha256-darwin-x64"],
  ] as const)(
    "is of the archive for %s %s, by that archive's sum",
    (platform, arch, archive, key) => {
      const file = new URL("../../deploy/pins.json", import.meta.url);
      const { opencode } = JSON.parse(readFileSync(file, "utf8"));

      const pin = opencodePin(thisHost(platform, arch));

      expect(pin).toEqual({ tag: opencode.tag, archive, sha256: opencode[key] });
      expect(pin.sha256).toMatch(/^[0-9a-f]{64}$/);
    },
  );
});
