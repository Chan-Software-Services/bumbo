import { readdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { claudeCodeHarness } from "../../src/harness/claude-code/claude-code.ts";
import { harnessContract } from "../contract/harness.ts";
import { stubbedClaude } from "../support/claude-code.ts";
import { notedGroups, oneProgram } from "../support/groups.ts";
import { toolTurn } from "../support/turn.ts";

harnessContract("Claude Code", stubbedClaude);

describe("the Claude Code adapter", () => {
  let claude: ReturnType<typeof stubbedClaude>;

  beforeEach(() => {
    claude = stubbedClaude();
  });

  afterEach(() => {
    return claude.close();
  });

  const job = async (message: string, instructions = "You are Bumbo.") => ({
    instructions,
    message,
    tools: (await toolTurn()).access,
    timeoutMs: 20_000,
  });

  const talk = async (message: string, resume?: string) => ({
    ...(await job(message)),
    conversationId: "thread-1",
    resume,
  });

  /** The arguments `claude` is always started with, before any `--resume`. */
  const ARGS = [
    "-p",
    "--output-format",
    "json",
    "--model",
    "sonnet",
    "--tools",
    "",
    "--strict-mcp-config",
    "--mcp-config",
    "mcp.json",
    "--allowedTools",
    "mcp__bumbo__*",
    "--setting-sources",
    "",
    "--append-system-prompt-file",
    "instructions.md",
    // Or a resumed session would keep the system prompt it began with.
    "--system-prompt-snapshot",
    "off",
  ];

  test("tells the host's process groups of each turn's as it starts and as it ends", async () => {
    const groups = notedGroups();
    const harness = claudeCodeHarness(claude.paths, groups)(claude.settings);
    claude.script({ reply: "Added." });

    await harness.runJob(await job("add twine"));

    expect(groups.told).toEqual(oneProgram(groups));
  });

  test("tells them that a turn which took too long has ended", async () => {
    const groups = notedGroups();
    const harness = claudeCodeHarness(claude.paths, groups)(claude.settings);
    claude.script({ reply: "Added.", held: true });

    const turn = harness.runJob({ ...(await job("add twine")), timeoutMs: 1500 });

    await expect(turn).rejects.toMatchObject({ kind: "timeout" });
    expect(groups.told).toEqual(oneProgram(groups));
  });

  test("runs claude with the message on its stdin and nothing private on its command line", async () => {
    const request = await job(
      "add twine, as message-marker says",
      "You are Bumbo, as instructions-marker says.",
    );
    claude.script({ reply: "Added." });

    await claude.harness.runJob(request);

    const [start] = claude.starts();
    expect(start?.args).toEqual(ARGS);
    for (const secret of ["message-marker", "instructions-marker", request.tools.token]) {
      expect(start?.args.join(" ")).not.toContain(secret);
    }
    expect(start?.stdin).toBe("add twine, as message-marker says");
    // All the stub writes down of its environment: the variables a test here reads.
    expect(start?.env).toEqual({
      DISABLE_AUTOUPDATER: "1",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    });
  });

  test("keeps the service's Discord token from claude", async () => {
    vi.stubEnv("DISCORD_TOKEN", "made-up");
    claude.script({ reply: "Hello." });

    await claude.harness.runJob(await job("hello"));

    const [start] = claude.starts();
    expect(start?.env).not.toHaveProperty("DISCORD_TOKEN");
    expect(start?.env.DISABLE_AUTOUPDATER).toBe("1");
  });

  test("gives the turn its files in a directory of its own, which it then removes", async () => {
    const request = await job("hello", "You are Bumbo, as instructions-marker says.");
    claude.script({ reply: "Hello." });

    await claude.harness.runJob(request);

    const [start] = claude.starts();
    expect(dirname(start?.cwd ?? "")).toBe(claude.paths.turns);
    expect(start?.cwdMode).toBe(0o700);
    expect(Object.keys(start?.files ?? {}).sort()).toEqual(["instructions.md", "mcp.json"]);
    expect(start?.files["instructions.md"]).toEqual({
      mode: 0o600,
      text: "You are Bumbo, as instructions-marker says.",
    });
    expect(start?.files["mcp.json"]?.mode).toBe(0o600);
    expect(JSON.parse(start?.files["mcp.json"]?.text ?? "")).toEqual({
      mcpServers: {
        bumbo: {
          type: "http",
          url: request.tools.url,
          headers: { Authorization: `Bearer ${request.tools.token}` },
        },
      },
    });
    expect(readdirSync(claude.paths.turns)).toEqual([]);
  });

  test("resumes a conversation's session, with this turn's instructions", async () => {
    claude.script({ reply: "Noted." }, { reply: "Twine." });
    const first = await claude.harness.continueConversation(await talk("remember twine"));

    const second = await claude.harness.continueConversation({
      ...(await talk("what was it?", first.resume)),
      instructions: "You are Bumbo, as later-marker says.",
    });

    const [, start] = claude.starts();
    expect(start?.args).toEqual([...ARGS, "--resume", first.resume]);
    expect(start?.files["instructions.md"]?.text).toContain("later-marker");
    expect(second).toEqual({ text: "Twine.", resume: first.resume });
  });

  test("answers expired for a session whose files are gone", async () => {
    claude.script({ reply: "Noted." });
    const first = await claude.harness.continueConversation(await talk("remember twine"));
    rmSync(claude.projects, { recursive: true });

    const answer = claude.harness.continueConversation(await talk("what was it?", first.resume));

    await expect(answer).rejects.toMatchObject({ kind: "expired" });
  });
});

describe("what Claude Code's answer means", () => {
  let claude: ReturnType<typeof stubbedClaude>;

  beforeEach(() => {
    claude = stubbedClaude();
  });

  afterEach(() => {
    return claude.close();
  });

  const ask = () =>
    claude.harness.runJob({
      instructions: "You are Bumbo.",
      message: "hello",
      tools: { url: "http://127.0.0.1:9/mcp", token: "made-up" },
      timeoutMs: 20_000,
    });

  const result = (fields: object) =>
    JSON.stringify({ type: "result", subtype: "success", session_id: "s-1", ...fields });

  const failed = (status?: number) =>
    result({ is_error: true, result: "API Error", api_error_status: status });

  test.each([
    ["an authentication error", failed(401), 1, "refused"],
    ["a forbidden request", failed(403), 1, "refused"],
    ["a rate limit", failed(429), 1, "refused"],
    ["an invalid request", failed(400), 1, "refused"],
    ["a server error", failed(529), 1, "unavailable"],
    ["an error of no status", failed(), 0, "unavailable"],
    [
      "a turn cut short",
      result({ subtype: "error_during_execution", is_error: true }),
      1,
      "unavailable",
    ],
    ["a failing exit and no result", "", 1, "unavailable"],
    ["no result and a good exit", "Welcome!", 0, "bad-output"],
    ["no words", result({ is_error: false, result: " " }), 0, "bad-output"],
    [
      "no session",
      JSON.stringify({ type: "result", is_error: false, result: "Hi." }),
      0,
      "bad-output",
    ],
  ])("%s is %s", async (_case, stdout, code, kind) => {
    claude.script({ stdout, code });

    await expect(ask()).rejects.toMatchObject({ kind });
  });

  test("a binary that is not there is unavailable", async () => {
    const harness = claudeCodeHarness({ ...claude.paths, binary: `${claude.paths.binary}-gone` });

    const answer = harness(claude.settings).runJob({
      instructions: "You are Bumbo.",
      message: "hello",
      tools: { url: "http://127.0.0.1:9/mcp", token: "made-up" },
      timeoutMs: 20_000,
    });

    await expect(answer).rejects.toMatchObject({ kind: "unavailable" });
  });
});
