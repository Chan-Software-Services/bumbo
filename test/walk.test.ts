// The walk: a fresh session with the home's tools and no other finds out where things stand. The
// model here is the scripted one, so this shows that such a session reaches the home through
// OpenCode; what a real model makes of the question is seen on the host alone.
import { expect, onTestFinished, test } from "vitest";
import { WALK_QUESTION } from "../src/engine/walk.ts";
import { scriptedOpencode } from "./support/opencode.ts";
import { toolTurn } from "./support/turn.ts";

test("the walk's session reads the home's index first", async () => {
  const opencode = await scriptedOpencode();
  onTestFinished(() => opencode.close());
  const called: string[] = [];
  const { home, access } = await toolTurn({ called: (tool) => called.push(tool) });
  opencode.script({ calls: [{ tool: "home_index", args: {} }], reply: "Read." });

  await opencode.harness.runJob({
    instructions: "You are Bumbo.",
    message: WALK_QUESTION,
    tools: access,
    timeoutMs: 60_000,
  });

  expect(called[0]).toBe("home_index");
  // The tool's result as the model got it: the blocks, as JSON.
  const heard = opencode.model.requests.at(-1)?.messages.at(-1)?.text ?? "";
  expect(JSON.parse(heard)).toContainEqual({ origin: "code", text: home.read("INDEX.md") });
});
