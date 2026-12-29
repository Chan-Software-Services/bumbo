// The OpenCode 2 adapter: each turn is one `opencode run` in a turn directory. It holds the
// configuration that gives the model its instructions and the turn's tools, and loads the plugin in
// `await-tools/`, which holds the message back until the tools are there and writes how that ended
// to the directory's `tools-wait`: nothing, or why they did not come. OpenCode goes on with a session
// in the directory it began in, so each of a session's turns makes that one again.
import { realpathSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Settings } from "../../home/settings.ts";
import type { ProcessGroups } from "../../host/port.ts";
import { type Day, dayIn } from "../../todo/dates.ts";
import {
  type Answer,
  type Harness,
  HarnessError,
  type HarnessFactory,
  type JobRequest,
} from "../port.ts";
import {
  type Exit,
  executeTurn,
  QUIET,
  removeTurnDirectories,
  withoutSecrets,
  withTurnDirectory,
} from "../process.ts";
import { answerOf } from "./answer.ts";
import type { AwaitToolsOptions } from "./await-tools/index.ts";
import { weekDatabase } from "./databases.ts";

export interface OpencodePaths {
  /** The pinned `opencode`. */
  binary: string;
  /** The pinned `claude`, which OpenCode's Claude Agent provider runs. */
  claude: string;
  /** Where each turn's directory is made. */
  turns: string;
  /** Where OpenCode keeps its sessions, a database for each week. */
  databases: string;
  /** The names of the service's secrets, which no turn's process is given. */
  secrets: readonly string[];
}

const AGENT = "bumbo";

const TOOL_SERVER = "bumbo";

/** The longest a turn waits for its tools: less than the 30 seconds OpenCode gives a connection. */
const TOOLS_LIMIT_MS = 25_000;

/** The variables OpenCode takes configuration from, any of which would override the turn's own. */
const CONFIGURES = /^OPENCODE_(CONFIG|DISABLE_PROJECT_CONFIG)/;

function inherited(secrets: readonly string[]): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(withoutSecrets(secrets)).filter(([name]) => !CONFIGURES.test(name)),
  );
}

/** The configuration entry of the plugin that has a turn wait for its tools. */
function toolsWaitEntry(outcome: string, timeoutMs: number) {
  const options: AwaitToolsOptions = {
    server: TOOL_SERVER,
    // A short turn waits at most a quarter of its time, so as to end with the reason, not a timeout.
    limitMs: Math.min(TOOLS_LIMIT_MS, timeoutMs / 4),
    outcome,
  };
  return { package: join(import.meta.dirname, "await-tools"), options };
}

/**
 * The answer of a run whose turn waited for its tools. The plugin's reason comes before anything the
 * run printed, and a run that failed by itself keeps its own error. An answer with no word of the
 * wait is none: OpenCode only logs a plugin it cannot load, and asks the model without it.
 */
async function answerAfterWait(outcome: string, { code, stdout, stderr }: Exit): Promise<Answer> {
  const reason = await readFile(outcome, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (reason) throw new HarnessError("unavailable", `OpenCode: ${reason}`);
  const answer = answerOf(code, stdout, stderr);
  if (reason === undefined) {
    throw new HarnessError("unavailable", "OpenCode answered without waiting for Bumbo's tools.");
  }
  return answer;
}

/**
 * The configuration's `providers` for a model of the Claude Agent provider. OpenCode uses that
 * provider when its database holds a connection for it or the configuration names it, and each
 * week's new database holds none. The model is named too, with the variant after its `#`, since a
 * new database has no list of them. A variant of this provider is an effort, as its own list has it.
 */
function claudeAgent(model: string) {
  const [, name, effort] = /^claude-agent\/([^#]+)(?:#(.+))?/.exec(model) ?? [];
  if (name === undefined) return {};
  const variants = effort === undefined ? [] : [{ id: effort, settings: { effort } }];
  return { "claude-agent": { models: { [name]: { variants } } } };
}

function config(
  model: string,
  { instructions, tools }: JobRequest,
  entry: ReturnType<typeof toolsWaitEntry>,
) {
  return {
    providers: claudeAgent(model),
    agents: {
      // It would ask the model to name each session, which nothing reads.
      title: { disabled: true },
      [AGENT]: {
        mode: "primary",
        system: instructions,
        permissions: [
          { action: "*", resource: "*", effect: "deny" },
          { action: `${TOOL_SERVER}_*`, resource: "*", effect: "allow" },
        ],
      },
    },
    mcp: {
      servers: {
        [TOOL_SERVER]: {
          type: "remote",
          url: tools.url,
          headers: { Authorization: "Bearer {env:BUMBO_SESSION_TOKEN}" },
          oauth: false,
          codemode: false,
        },
      },
    },
    plugins: [entry],
    websearch: false,
    share: "disabled",
  };
}

/** The ISO 8601 year and week of a day, as `2026-W53`. */
function isoWeek(day: Day): string {
  const date = new Date(`${day}T00:00:00Z`);
  // A week belongs to the year its Thursday is in, and is numbered from that year's first one.
  date.setUTCDate(date.getUTCDate() + 3 - ((date.getUTCDay() + 6) % 7));
  const year = date.getUTCFullYear();
  const week = 1 + Math.floor((date.getTime() - Date.UTC(year, 0, 1)) / (7 * 86_400_000));
  return `${year}-W${String(week).padStart(2, "0")}`;
}

/**
 * The name of the turn directory a session began in. Undefined when the database does not hold the
 * session, under whose ID OpenCode would start a new one, or when it began outside `turns`.
 */
function turnDirectoryOf(turns: string, database: string, session: string): string | undefined {
  try {
    const db = new DatabaseSync(database, { readOnly: true, timeout: 5000 });
    try {
      const row = db.prepare("SELECT directory FROM session_v2 WHERE id = ?").get(session);
      if (row === undefined) return undefined;
      const directory = String(row.directory);
      // It is removed after the turn, so nothing anywhere else is to be taken for it.
      return dirname(directory) === realpathSync(turns) ? basename(directory) : undefined;
    } finally {
      db.close();
    }
  } catch {
    // A database that is not there, or cannot be read, holds no session: the engine replays the
    // conversation into a new one.
    return undefined;
  }
}

/** OpenCode, which tells `groups` of the process group of each turn. */
export function opencodeHarness(
  paths: OpencodePaths,
  now: () => Date = () => new Date(),
  groups?: ProcessGroups,
): HarnessFactory {
  const harness = (settings: Settings): Harness => {
    async function turn(request: JobRequest, resume?: string): Promise<Answer> {
      const week = isoWeek(dayIn(settings.zone, now()));
      const database = join(paths.databases, weekDatabase(week));
      let directoryName: string | undefined;
      if (resume !== undefined) {
        directoryName = turnDirectoryOf(paths.turns, database, resume);
        if (directoryName === undefined) throw new HarnessError("expired");
      }
      await mkdir(paths.databases, { recursive: true, mode: 0o700 });

      const inDirectory = async (directory: string) => {
        const outcome = join(directory, "tools-wait");
        const entry = toolsWaitEntry(outcome, request.timeoutMs);
        const written = JSON.stringify(config(settings.model.opencode, request, entry));
        await writeFile(join(directory, "opencode.jsonc"), written, { mode: 0o600 });
        const exit = await executeTurn(
          "OpenCode",
          {
            command: paths.binary,
            args: [
              "run",
              // A server of this run's own, so that no other shares its configuration or token.
              "--standalone",
              "--format",
              "json",
              "--agent",
              AGENT,
              "--model",
              settings.model.opencode,
              ...(resume === undefined ? [] : ["--session", resume]),
            ],
            cwd: directory,
            env: {
              ...inherited(paths.secrets),
              BUMBO_SESSION_TOKEN: request.tools.token,
              OPENCODE_DB: database,
              OPENCODE_CLAUDE_PATH: paths.claude,
              ...QUIET,
            },
            input: request.message,
            timeoutMs: request.timeoutMs,
          },
          groups,
        );
        return answerAfterWait(outcome, exit);
      };
      return withTurnDirectory(paths.turns, inDirectory, directoryName);
    }

    return {
      runJob: (request) => turn(request),
      continueConversation: (request) => turn(request, request.resume),
    };
  };
  return Object.assign(harness, {
    removeTurnDirectories: () => removeTurnDirectories(paths.turns),
  });
}
