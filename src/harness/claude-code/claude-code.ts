// The Claude Code adapter: each turn is one `claude -p` in a turn directory, which holds the
// instructions and the configuration of the one MCP server it has, the turn's tools. Claude Code
// resumes a session only from the directory it began in, so each turn of a conversation makes that
// one again.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Settings } from "../../home/settings.ts";
import {
  type Answer,
  HarnessError,
  type HarnessFactory,
  type JobRequest,
  type ToolAccess,
} from "../port.ts";
import { execute, withTurnDirectory } from "../process.ts";
import { answerOf } from "./answer.ts";

export interface ClaudeCodePaths {
  /** The pinned `claude`. */
  binary: string;
  /** Where each turn's directory is made. */
  turns: string;
}

function mcp(tools: ToolAccess) {
  return {
    mcpServers: {
      bumbo: {
        type: "http",
        url: tools.url,
        headers: { Authorization: `Bearer ${tools.token}` },
      },
    },
  };
}

export function claudeCodeHarness(paths: ClaudeCodePaths): HarnessFactory {
  return (settings: Settings) => {
    async function turn(request: JobRequest, resume?: string, name?: string): Promise<Answer> {
      const inDirectory = async (directory: string) => {
        const write = (file: string, text: string) =>
          writeFile(join(directory, file), text, { mode: 0o600 });
        await write("mcp.json", JSON.stringify(mcp(request.tools)));
        await write("instructions.md", request.instructions);
        const exit = await execute({
          command: paths.binary,
          args: [
            "-p",
            "--output-format",
            "json",
            "--model",
            settings.model["claude-code"],
            // None of its own tools, and no MCP server or settings but the turn's.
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
            ...(resume === undefined ? [] : ["--resume", resume]),
          ],
          cwd: directory,
          env: {
            ...process.env,
            DISABLE_AUTOUPDATER: "1",
            CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
          },
          input: request.message,
          timeoutMs: request.timeoutMs,
        }).catch((error: Error) => {
          throw new HarnessError("unavailable", `Claude Code did not start: ${error.message}`);
        });
        if (exit.timedOut) throw new HarnessError("timeout");
        return answerOf(exit);
      };
      return withTurnDirectory(paths.turns, inDirectory, name);
    }

    return {
      runJob: (request) => turn(request),
      // The engine runs one turn of a conversation at a time, so none removes another's files.
      continueConversation: (request) =>
        turn(request, request.resume, `conversation-${request.conversationId}`),
    };
  };
}
