// The tools a model session has, served over MCP on this host alone, with one token for each turn.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { ZodRawShape } from "zod";
import type { ToolAccess } from "../harness/port.ts";

/** Who wrote a text: Daniel, Bumbo's code, or anyone else. */
export type Origin = "daniel" | "code" | "outside";

export interface Part {
  origin: Origin;
  text: string;
}

export interface Tool {
  name: string;
  description: string;
  input: ZodRawShape;
  /** The texts of the result, each with its origin. It throws what the model is to be told. */
  run(args: Record<string, unknown>): Part[] | Promise<Part[]>;
}

/** What the tool server asks of the turn it serves. */
export interface TurnTools {
  tools: Tool[];
  /** The session has been handed outside text. */
  taint(): void;
}

export interface OpenTurn {
  access: ToolAccess;
  /** Makes the token no good. */
  end(): void;
}

export interface ToolServer {
  open(turn: TurnTools): OpenTurn;
  close(): Promise<void>;
}

/** The server of one request: the SDK's stateless transport serves no more than that. */
function serverFor({ tools, taint }: TurnTools, over: () => boolean): McpServer {
  const server = new McpServer({ name: "bumbo", version: "1.0.0" });
  for (const { name, description, input, run } of tools) {
    server.registerTool(name, { description, inputSchema: input }, async (args) => {
      let parts: Part[];
      let isError = false;
      try {
        // Asked here, as the body of a request admitted in time may arrive after its turn.
        if (over()) throw new Error("The turn has ended.");
        parts = await run(args as Record<string, unknown>);
      } catch (error) {
        parts = [{ origin: "code", text: (error as Error).message }];
        isError = true;
      }
      // Before the session has it.
      if (parts.some((part) => part.origin === "outside")) taint();
      // As JSON, so that no text can pass itself off as another's origin.
      return { content: [{ type: "text" as const, text: JSON.stringify(parts) }], isError };
    });
  }
  return server;
}

/**
 * Starts the tool server on a port of the host's choosing. `refused` is told of a request with no
 * token that is good.
 */
export async function toolServer(refused: () => Promise<void>): Promise<ToolServer> {
  interface Entry {
    token: Buffer;
    turn: TurnTools;
  }
  const turns = new Set<Entry>();

  function turnOf(request: IncomingMessage): Entry | undefined {
    const [, written] = /^Bearer (\S+)$/i.exec(request.headers.authorization ?? "") ?? [];
    const given = Buffer.from(written ?? "");
    for (const entry of turns) {
      const { token } = entry;
      if (token.length === given.length && timingSafeEqual(token, given)) return entry;
    }
    return undefined;
  }

  async function serve(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const entry = turnOf(request);
    if (!entry) {
      response.writeHead(401).end();
      return refused();
    }
    // With no session there is no stream to open, which this answer tells a client.
    if (request.method !== "POST") {
      response.writeHead(405, { allow: "POST" }).end();
      return;
    }
    const server = serverFor(entry.turn, () => !turns.has(entry));
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    response.on("close", () => void server.close());
    await server.connect(transport);
    await transport.handleRequest(request, response);
  }

  const http = createServer((request, response) => {
    serve(request, response).catch((error: Error) => {
      console.error(`A tool request failed: ${error.message}`);
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(0, "127.0.0.1", resolve);
  });
  const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`;

  return {
    open: (turn) => {
      const token = randomBytes(32).toString("hex");
      const entry = { token: Buffer.from(token), turn };
      turns.add(entry);
      return { access: { url, token }, end: () => void turns.delete(entry) };
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        http.close((error) => (error ? reject(error) : resolve()));
        http.closeAllConnections();
      }),
  };
}
