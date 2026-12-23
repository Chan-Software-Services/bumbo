import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/** One thing the stand-in model says: the tools it calls, or its reply. No reply: it never answers. */
export interface ModelTurn {
  calls?: readonly { tool: string; args: Record<string, unknown> }[];
  reply?: string;
}

/** A request the stand-in model was sent, as far as a test reads it. */
export interface ModelRequest {
  model: string;
  tools: string[];
  messages: { role: string; text: string }[];
}

export interface ScriptedModel {
  /** The OpenAI-compatible base URL. */
  url: string;
  requests: ModelRequest[];
  /** What the model says, one per request. */
  script(...turns: ModelTurn[]): void;
  close(): Promise<void>;
}

interface Completion {
  model: string;
  stream?: boolean;
  tools?: { function: { name: string } }[];
  messages: { role: string; content?: string | { text?: string }[] | null }[];
}

/**
 * An OpenAI-compatible model server that answers from a script, so the real harness binary runs
 * with no account.
 */
export async function scriptedModel(): Promise<ScriptedModel> {
  const turns: ModelTurn[] = [];
  const requests: ModelRequest[] = [];
  let calls = 0;

  async function answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    let body = "";
    for await (const chunk of request) body += chunk;
    const asked = JSON.parse(body) as Completion;
    requests.push({
      model: asked.model,
      tools: (asked.tools ?? []).map((tool) => tool.function.name),
      messages: asked.messages.map(({ role, content }) => ({
        role,
        text: Array.isArray(content)
          ? content.map((part) => part.text ?? "").join("")
          : (content ?? ""),
      })),
    });
    const turn = turns.shift();
    if (!turn) {
      response.writeHead(400, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "the model's script has run out" } }));
      return;
    }
    if (!turn.calls && turn.reply === undefined) return;

    const toolCalls = turn.calls?.map((call, index) => ({
      index,
      id: `call_${++calls}`,
      type: "function",
      function: { name: call.tool, arguments: JSON.stringify(call.args) },
    }));
    const message = toolCalls
      ? { role: "assistant", content: null, tool_calls: toolCalls }
      : { role: "assistant", content: turn.reply };
    const finish = toolCalls ? "tool_calls" : "stop";
    const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 };
    const head = { id: "chatcmpl-scripted", created: 0, model: asked.model };

    if (!asked.stream) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          ...head,
          object: "chat.completion",
          choices: [{ index: 0, message, finish_reason: finish }],
          usage,
        }),
      );
      return;
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    for (const chunk of [
      { choices: [{ index: 0, delta: message, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: finish }], usage },
    ]) {
      const data = JSON.stringify({ ...head, object: "chat.completion.chunk", ...chunk });
      response.write(`data: ${data}\n\n`);
    }
    response.end("data: [DONE]\n\n");
  }

  const server = createServer((request, response) => {
    answer(request, response).catch((error) => {
      response.writeHead(500);
      response.end(String(error));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}/v1`,
    requests,
    script(...next) {
      turns.push(...next);
    },
    close() {
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
