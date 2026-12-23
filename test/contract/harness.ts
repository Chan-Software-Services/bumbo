// What every harness adapter does: each adapter's own test file calls this with a way to make it.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Harness, HarnessError } from "../../src/harness/port.ts";
import { openHome } from "../../src/home/home.ts";
import { openTodo } from "../../src/todo/todo.ts";
import { type OpenTurn, type ToolServer, toolServer } from "../../src/tools/server.ts";
import { bumboTools } from "../../src/tools/tools.ts";
import { freshHome, read } from "../support/home.ts";

/** What the model does in one turn of a case, for the adapter's stand-in model to play. */
export interface ScriptedTurn {
  /** The tools it calls, in order. */
  calls?: { tool: string; args: Record<string, unknown> }[];
  /** The words it then answers. A turn without them is never answered. */
  reply?: string;
}

export interface Subject {
  harness: Harness;
  /** Tells the stand-in model how to take the next turns, one for each. */
  script(...turns: ScriptedTurn[]): void;
  /** The tools the model was last offered; a harness with no model offers none. */
  offered?(): string[];
  close?(): Promise<void>;
}

const NOW = new Date("2026-12-23T01:00:00Z");

export function harnessContract(name: string, make: () => Subject | Promise<Subject>): void {
  describe(`the harness contract: ${name}`, () => {
    let subject: Subject;
    let server: ToolServer;
    let turn: OpenTurn;
    let homeDir: string;
    let tools: string[];

    beforeEach(async () => {
      subject = await make();
      homeDir = freshHome();
      const home = openHome(homeDir);
      const todo = openTodo(home, () => NOW);
      const board = { refresh: async () => {}, waitingCards: () => 0 };
      server = await toolServer(async () => {});
      const served = bumboTools({ home, todo, board, changed: () => {} });
      tools = served.map(({ name }) => name);
      turn = server.open({ tools: served, taint: () => {} });
    });

    afterEach(async () => {
      turn.end();
      await server.close();
      await subject.close?.();
    });

    const request = (message: string, timeoutMs = 60_000) => ({
      instructions: "You are Bumbo.",
      message,
      tools: turn.access,
      timeoutMs,
    });
    const talk = (message: string, resume?: string) => ({
      ...request(message),
      conversationId: "thread-1",
      resume,
    });

    it("answers a job with the model's words", async () => {
      subject.script({ reply: "Twine is on the list." });

      const answer = await subject.harness.runJob(request("What is on the list?"));

      expect(answer.text).toBe("Twine is on the list.");
    });

    it("lets the model call a tool that changes the day file", async () => {
      subject.script({
        calls: [{ tool: "todo_add", args: { texts: ["twine"] } }],
        reply: "Added.",
      });

      const answer = await subject.harness.continueConversation(talk("add twine"));

      expect(answer.text).toBe("Added.");
      expect(read(homeDir, "todo/2026-12-23.md")).toContain("1. twine");
    });

    it("offers the model the bumbo tools and no other", async ({ skip }) => {
      skip(!subject.offered, "no model is behind this harness");
      subject.script({ reply: "These." });

      await subject.harness.runJob(request("List your tools."));

      expect(subject.offered?.().sort()).toEqual(tools.sort());
    });

    it("goes on in the session an earlier answer gave", async () => {
      subject.script({ reply: "Noted." }, { reply: "Twine." });
      const first = await subject.harness.continueConversation(talk("remember twine"));

      const second = await subject.harness.continueConversation(talk("what was it?", first.resume));

      expect(second.text).toBe("Twine.");
      expect(second.resume).toBe(first.resume);
    });

    it("answers expired for a session it does not have", async () => {
      subject.script({ reply: "Never said." });

      const answer = subject.harness.continueConversation(talk("hello", "no-such-session"));

      await expect(answer).rejects.toThrow(HarnessError);
      await expect(answer).rejects.toMatchObject({ kind: "expired" });
    });

    it("answers timeout when the model takes longer than the turn may", async () => {
      subject.script({});

      const answer = subject.harness.runJob(request("hello", 500));

      await expect(answer).rejects.toThrow(HarnessError);
      await expect(answer).rejects.toMatchObject({ kind: "timeout" });
    });
  });
}
