// A stand-in for `claude -p`, run as a process: it records how it was started and answers the next
// canned turn, calling the tools that turn names on the server `mcp.json` gives it. It keeps a
// session file where Claude Code keeps one, so that a session whose file is gone is not found.
import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

/** What one run of the stub does. One with no `reply` and no `stdout` never ends. */
export interface CannedTurn {
  calls?: { tool: string; args: Record<string, unknown> }[] | undefined;
  /** The model's words. */
  reply?: string | undefined;
  /** Printed as it is, in place of a result. */
  stdout?: string;
  stderr?: string;
  /** The exit code of a run that prints `stdout`. */
  code?: number;
  /** Keeps the run, its session found, from going on until the test releases it. */
  held?: boolean;
}

/** What one run of the stub was given. */
export interface Run {
  args: string[];
  stdin: string;
  env: Record<string, string>;
  cwd: string;
  cwdMode: number;
  /** The files of the working directory, by name. */
  files: Record<string, { mode: number; text: string }>;
}

const [control = "", ...args] = process.argv.slice(2);
const cwd = process.cwd();
const stdin = await text(process.stdin);
const mode = (path: string) => statSync(path).mode & 0o777;

const run = {
  args,
  stdin,
  env: process.env,
  cwd,
  cwdMode: mode(cwd),
  files: Object.fromEntries(
    readdirSync(cwd).map((name) => [
      name,
      { mode: mode(join(cwd, name)), text: readFileSync(join(cwd, name), "utf8") },
    ]),
  ),
};
appendFileSync(join(control, "runs.jsonl"), `${JSON.stringify(run)}\n`, { mode: 0o600 });

// Claude Code files a session under the directory it began in, and resumes it from there alone.
const sessions = join(process.env.HOME ?? "", ".claude/projects", cwd.replace(/[^a-z0-9]/gi, "-"));
const resumed = args.includes("--resume") ? args[args.indexOf("--resume") + 1] : undefined;
const session = resumed ?? randomUUID();
const sessionFile = join(sessions, `${session}.jsonl`);

function end(stdout: string, stderr: string, code: number): void {
  process.stdout.write(stdout);
  process.stderr.write(stderr);
  process.exitCode = code;
}

async function callTools(calls: NonNullable<CannedTurn["calls"]>): Promise<void> {
  const { mcpServers } = JSON.parse(readFileSync(join(cwd, "mcp.json"), "utf8"));
  const { url, headers } = mcpServers.bumbo;
  const client = new Client({ name: "stub-claude", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }),
  );
  for (const { tool, args } of calls) await client.callTool({ name: tool, arguments: args });
  await client.close();
}

if (resumed !== undefined && !existsSync(sessionFile)) {
  // As the CLI says it, and before a canned turn is taken, so that the next run gets this one's.
  end("", `No conversation found with session ID: ${resumed}\n`, 1);
} else {
  const queue = join(control, "turns.json");
  const [turn, ...rest]: CannedTurn[] = JSON.parse(readFileSync(queue, "utf8"));
  writeFileSync(queue, JSON.stringify(rest));
  if (!turn) {
    end("", "The stub claude has no turn for this run\n", 2);
  } else {
    if (turn.held) {
      writeFileSync(join(control, "held"), "");
      while (!existsSync(join(control, "release"))) {
        await new Promise((go) => setTimeout(go, 10));
      }
    }
    if (turn.calls) await callTools(turn.calls);
    if (turn.stdout !== undefined) {
      end(turn.stdout, turn.stderr ?? "", turn.code ?? 0);
    } else if (turn.reply !== undefined) {
      mkdirSync(sessions, { recursive: true });
      appendFileSync(sessionFile, `${JSON.stringify({ user: stdin, reply: turn.reply })}\n`);
      const result = {
        type: "result",
        subtype: "success",
        is_error: false,
        result: turn.reply,
        session_id: session,
      };
      end(`${JSON.stringify(result)}\n`, "", 0);
    } else {
      setInterval(() => {}, 1000);
    }
  }
}
