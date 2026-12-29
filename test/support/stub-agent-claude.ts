// A stand-in for the `claude` that OpenCode's Claude Agent provider runs, as a process: it speaks the
// Agent SDK's messages, one JSON a line both ways, and answers each prompt with the model and the
// effort it was started for and the tools it is offered.
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
/** The value of a `--flag=value`, which is how the Agent SDK writes each one read here. */
const argument = (flag: string) =>
  args.find((one) => one.startsWith(`${flag}=`))?.slice(flag.length + 1);
const model = argument("--model");
const effort = argument("--effort");
const session = argument("--resume") ?? argument("--session-id") ?? randomUUID();

const say = (message: object) => process.stdout.write(`${JSON.stringify(message)}\n`);

const MODEL = { value: "sonnet", displayName: "Sonnet", description: "A made-up model" };

/** What each request the provider makes is answered with; any other gets nothing in particular. */
const ANSWERS: Record<string, object> = {
  initialize: {
    commands: [],
    agents: [],
    output_style: "default",
    available_output_styles: ["default"],
    models: [MODEL],
    account: { tokenSource: "made-up" },
    claude_code_version: "2.1.354",
  },
  get_context_usage: { rawMaxTokens: 200_000 },
};

function answer(text: string): void {
  const of = { session_id: session, parent_tool_use_id: null };
  const event = (event: object) => say({ type: "stream_event", ...of, uuid: randomUUID(), event });
  const usage = { input_tokens: 1, output_tokens: 1 };
  const message = { id: `msg_${randomUUID()}`, type: "message", role: "assistant", model };
  say({
    type: "system",
    subtype: "init",
    session_id: session,
    uuid: randomUUID(),
    model,
    tools: [],
    mcp_servers: [{ name: "opencode", status: "connected" }],
  });
  event({ type: "message_start", message: { ...message, content: [], stop_reason: null, usage } });
  event({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
  event({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } });
  event({ type: "content_block_stop", index: 0 });
  const content = [{ type: "text", text }];
  say({
    type: "assistant",
    ...of,
    uuid: randomUUID(),
    message: { ...message, content, stop_reason: "end_turn", usage },
  });
  event({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage });
  event({ type: "message_stop" });
  say({
    type: "result",
    subtype: "success",
    is_error: false,
    result: text,
    stop_reason: "end_turn",
    session_id: session,
    uuid: randomUUID(),
    num_turns: 1,
    duration_ms: 1,
    duration_api_ms: 1,
    total_cost_usd: 0,
    usage,
    modelUsage: {},
    permission_denials: [],
  });
}

/** Asks OpenCode, which serves the tools over the same lines, for those it offers. */
const askForTools = () =>
  say({
    type: "control_request",
    request_id: randomUUID(),
    request: {
      subtype: "mcp_message",
      server_name: "opencode",
      message: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
    },
  });

for await (const line of createInterface({ input: process.stdin })) {
  const { type, request_id, request, response } = JSON.parse(line);
  if (type === "control_request") {
    const given = ANSWERS[request.subtype] ?? {};
    say({
      type: "control_response",
      response: { subtype: "success", request_id, response: given },
    });
  }
  if (type === "user") askForTools();
  if (type === "control_response") {
    const tools: { name: string }[] = response.response?.mcp_response?.result?.tools ?? [];
    answer(JSON.stringify({ model, effort, tools: tools.map(({ name }) => name) }));
  }
}
