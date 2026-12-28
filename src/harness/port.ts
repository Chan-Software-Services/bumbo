// The harness port: the two requests the engine makes of whatever runs the model.
import type { Settings } from "../home/settings.ts";

/**
 * Why a turn has no answer: `expired` is for a harness that no longer has the session `resume`
 * names.
 */
export type HarnessErrorKind = "unavailable" | "refused" | "timeout" | "bad-output" | "expired";

export class HarnessError extends Error {
  readonly kind: HarnessErrorKind;
  /** Words for Daniel with the way out, where the harness knows one: the message is for the log. */
  readonly plain: string | undefined;

  constructor(kind: HarnessErrorKind, message: string = kind, plain?: string) {
    super(message);
    this.name = "HarnessError";
    this.kind = kind;
    this.plain = plain;
  }
}

/** The tool server of one turn: its address, and the token that is good until the turn ends. */
export interface ToolAccess {
  url: string;
  token: string;
}

export interface JobRequest {
  instructions: string;
  message: string;
  tools: ToolAccess;
  timeoutMs: number;
}

export interface ConversationRequest extends JobRequest {
  conversationId: string;
  /** What an earlier answer gave, to go on in its session; without it a new session starts. */
  resume: string | undefined;
}

export interface Answer {
  text: string;
  /** What a later request gives to go on in this answer's session. */
  resume: string;
}

/** Runs model turns. Both requests answer, or throw: a `HarnessError` when the turn itself failed. */
export interface Harness {
  runJob(request: JobRequest): Promise<Answer>;
  continueConversation(request: ConversationRequest): Promise<Answer>;
}

/** Makes the harness the settings name. */
export interface HarnessFactory {
  (settings: Settings): Harness;
  /** Removes the turn directories an earlier start left, where the harness makes any. */
  removeTurnDirectories?(): Promise<void>;
}
