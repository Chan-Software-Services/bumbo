// What `claude -p --output-format json` printed, as the harness port's answer or error.
import { type Answer, HarnessError } from "../port.ts";
import type { Exit } from "../process.ts";

/** How the CLI says that `--resume` names a session it does not have. */
const MISSING_SESSION = "No conversation found with session ID";

/** The API's statuses with which it said no: to the request, the account or the rate of them. */
const REFUSED = new Set([400, 401, 402, 403, 429]);

/** The one object the CLI prints, as far as this reads it. */
interface Result {
  type?: unknown;
  is_error?: unknown;
  result?: unknown;
  session_id?: unknown;
  api_error_status?: unknown;
}

function resultOf(stdout: string): Result | undefined {
  try {
    const parsed: Result | null = JSON.parse(stdout);
    return parsed?.type === "result" ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export function answerOf({ code, stdout, stderr }: Exit): Answer {
  const result = resultOf(stdout);
  if (code !== 0 || result?.is_error) {
    if (`${stdout}${stderr}`.includes(MISSING_SESSION)) throw new HarnessError("expired");
    const why = String(result?.result ?? (stderr.trim().slice(-500) || `exit ${code}`));
    const refused = REFUSED.has(Number(result?.api_error_status));
    throw new HarnessError(refused ? "refused" : "unavailable", `Claude Code failed: ${why}`);
  }
  const { result: text, session_id: session } = result ?? {};
  if (typeof text !== "string" || !text.trim() || typeof session !== "string" || !session) {
    throw new HarnessError("bad-output");
  }
  return { text, resume: session };
}
