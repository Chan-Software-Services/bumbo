// One turn of the bumbo tools on a home of its own, for a test that hands them to a harness.
import { onTestFinished } from "vitest";
import { openHome } from "../../src/home/home.ts";
import { openTodo } from "../../src/todo/todo.ts";
import { toolServer } from "../../src/tools/server.ts";
import { bumboTools } from "../../src/tools/tools.ts";
import { freshHome } from "./home.ts";

export interface TurnHooks {
  /** Runs while a tool call that changes the to-do does. */
  changed?(): void;
  /** Told the name of each tool as the session calls it. */
  called?(tool: string): void;
}

/** Serves the tools until the test ends. */
export async function toolTurn({ changed = () => {}, called = () => {} }: TurnHooks = {}) {
  const home = openHome(freshHome());
  const todo = openTodo(home, () => new Date("2026-12-23T01:00:00Z"));
  const board = { refresh: async () => {}, waitingCards: () => 0 };
  const server = await toolServer(async () => {});
  const lastSelfCheck = () => "Last self-check: none yet";
  const tools = bumboTools({ home, todo, board, changed, lastSelfCheck }).map((tool) => ({
    ...tool,
    run: (args: Record<string, unknown>) => {
      called(tool.name);
      return tool.run(args);
    },
  }));
  const turn = server.open({ tools, taint: () => {} });
  const bare = server.open({ tools: [], taint: () => {} });
  onTestFinished(async () => {
    turn.end();
    bare.end();
    await server.close();
  });
  const names = tools.map(({ name }) => name);
  return { home, access: turn.access, noTools: bare.access, names };
}
