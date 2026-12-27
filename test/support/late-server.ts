// A tool server that answers late, as one on a busy machine does.
import { createServer, type IncomingMessage, request, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { onTestFinished } from "vitest";
import type { ToolAccess } from "../../src/harness/port.ts";

/**
 * The same tools behind a server that answers nothing until `delayMs` after its first request, and
 * never when that is `Infinity`. It serves until the test ends.
 */
export async function answeringLate(access: ToolAccess, delayMs: number): Promise<ToolAccess> {
  let open: Promise<void> | undefined;

  async function pass(incoming: IncomingMessage, response: ServerResponse): Promise<void> {
    open ??= new Promise((resolve) => {
      if (Number.isFinite(delayMs)) setTimeout(resolve, delayMs);
    });
    await open;
    const { method, headers } = incoming;
    const onward = request(access.url, { method, headers }, (answer) => {
      response.writeHead(answer.statusCode ?? 500, answer.headers);
      answer.pipe(response);
    });
    onward.on("error", () => response.destroy());
    incoming.pipe(onward);
  }

  const server = createServer((incoming, response) => void pass(incoming, response));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => {
    server.closeAllConnections();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const { port } = server.address() as AddressInfo;
  return { ...access, url: `http://127.0.0.1:${port}/mcp` };
}
