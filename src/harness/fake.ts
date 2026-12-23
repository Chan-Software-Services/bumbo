// A harness with no model behind it, which answers from a script and calls the real tools.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  type Answer,
  type ConversationRequest,
  type Harness,
  HarnessError,
  type JobRequest,
  type ToolAccess,
} from "./port.ts";

export interface ToolResult {
  isError: boolean;
  /** The text of the result's content, as the model would read it. */
  text: string;
}

export interface FakeTurn {
  request: JobRequest | ConversationRequest;
  /** Calls a tool on the turn's tool server. */
  call(tool: string, args?: Record<string, unknown>): Promise<ToolResult>;
}

/** What the model does in one turn: the tools it calls, and the words it answers. */
export type Script = (turn: FakeTurn) => string | Promise<string>;

export interface FakeHarness extends Harness {
  /** The requests made of it, oldest first. */
  readonly requests: (JobRequest | ConversationRequest)[];
  /** Answers the next turns: one script each, in this order. */
  script(...scripts: Script[]): void;
  /** Loses every session, so that resuming one answers `expired`. */
  forget(): void;
}

async function callTool(
  { url, token }: ToolAccess,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  const client = new Client({ name: "fake-harness", version: "1.0.0" });
  const headers = { authorization: `Bearer ${token}` };
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }),
  );
  try {
    const result = await client.callTool({ name, arguments: args });
    const content = result.content as { type: string; text?: string }[];
    return {
      isError: result.isError === true,
      text: content.map((part) => part.text ?? "").join("\n"),
    };
  } finally {
    await client.close();
  }
}

/** Ends with `work`, or with `timeout` when that takes longer than a turn may. */
async function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new HarnessError("timeout")), ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

export function fakeHarness(): FakeHarness {
  const requests: (JobRequest | ConversationRequest)[] = [];
  const scripts: Script[] = [];
  const sessions = new Set<string>();
  let started = 0;

  async function answer(request: JobRequest, resume?: string): Promise<Answer> {
    requests.push(request);
    // Before a script is taken, so that the next request gets this one's.
    if (resume !== undefined && !sessions.has(resume)) throw new HarnessError("expired");
    const script = scripts.shift();
    if (!script) throw new Error("The fake harness has no script for this turn");
    const turn: FakeTurn = {
      request,
      call: (name, args = {}) => callTool(request.tools, name, args),
    };
    const text = await within(request.timeoutMs, Promise.resolve(script(turn)));
    const session = resume ?? `session-${++started}`;
    sessions.add(session);
    return { text, resume: session };
  }

  return {
    requests,
    script: (...more) => {
      scripts.push(...more);
    },
    forget: () => sessions.clear(),
    runJob: (request) => answer(request),
    continueConversation: (request) => answer(request, request.resume),
  };
}
