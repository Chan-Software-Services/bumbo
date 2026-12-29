// What `opencode run --format json` prints: one event a line, each naming its session.
import { SETTINGS_PATH } from "../../home/settings.ts";
import { type Answer, HarnessError, type HarnessErrorKind } from "../port.ts";

interface Event {
  /** `text`, `error`, `tool_use`, `step_start`, `step_finish` and others. */
  type: string;
  sessionID?: string;
  /** Of a `text` event: one whole piece of a message's words. */
  part?: { messageID?: string; text?: string };
  /** Of an `error` event, which ends a turn that failed. */
  error?: { type?: string; message?: string };
}

// The errors in which the model's provider said no. It is `bad-output` when its words made no
// sense, and every other failure leaves the model `unavailable`.
const REFUSED = /^provider\.(auth|quota|content-filter|go-access|invalid-request|[a-z-]*limit)$/;

function kindOf(type: string): HarnessErrorKind {
  if (type === "provider.invalid-output") return "bad-output";
  return REFUSED.test(type) ? "refused" : "unavailable";
}

/**
 * How OpenCode's message of a model that none of its usable providers offers begins. The type of that
 * error, `provider.no-route`, is also that of a variant it does not know and of a provider that does
 * not start.
 */
const UNAVAILABLE = "Model unavailable: ";
/** What to say of such a model. */
const NO_ROUTE =
  "OpenCode has no connection for the model, or does not know it; name another as " +
  `model.opencode in ${SETTINGS_PATH} and restart Bumbo, or switch with /harness set`;

function events(stdout: string): Event[] {
  return stdout
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => {
      try {
        return JSON.parse(line) as Event;
      } catch {
        throw new HarnessError("bad-output", "OpenCode printed a line that is no event.");
      }
    });
}

/** The reply and the session of a run that ended by itself, or the error it ended with. */
export function answerOf(code: number | null, stdout: string, stderr: string): Answer {
  const printed = events(stdout);
  const failed = printed.find((event) => event.type === "error")?.error;
  if (failed) {
    const type = failed.type ?? "unknown";
    const noRoute = type === "provider.no-route" && failed.message?.startsWith(UNAVAILABLE);
    const plain = noRoute ? NO_ROUTE : undefined;
    throw new HarnessError(kindOf(type), `OpenCode: ${type}: ${failed.message}`, plain);
  }
  if (code !== 0) {
    const said = stderr.trim().slice(-500);
    throw new HarnessError("unavailable", `OpenCode exited with ${code}: ${said}`);
  }

  // The reply is what the model said last: what it said before calling a tool is not part of it.
  const texts = printed.filter((event) => event.type === "text");
  const last = texts.at(-1)?.part?.messageID;
  const text = texts
    .filter((event) => event.part?.messageID === last)
    .map((event) => event.part?.text ?? "")
    .join("\n\n");
  const resume = printed.find((event) => event.sessionID)?.sessionID;
  if (!text.trim() || !resume) throw new HarnessError("bad-output", "OpenCode gave no reply.");
  return { text, resume };
}
