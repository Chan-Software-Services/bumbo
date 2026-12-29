import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach } from "vitest";
import { type FakeDoor, fakeDoor } from "../../src/door/fake.ts";
import { type Bumbo, type BumboOptions, startBumbo } from "../../src/engine/bumbo.ts";
import { fakeHarness } from "../../src/harness/fake.ts";
import type { HarnessFactory } from "../../src/harness/port.ts";
import { openHome } from "../../src/home/home.ts";
import { openTodo } from "../../src/todo/todo.ts";
import type { FakeClock } from "./clock.ts";
import { DANIEL } from "./daniel.ts";
import { fakeUnits } from "./updates.ts";

const running: Bumbo[] = [];
const doors = new Set<FakeDoor>();

afterEach(async () => {
  for (const bumbo of running.splice(0)) await bumbo.close();
  for (const door of doors) {
    doors.delete(door);
    door.check();
  }
});

/**
 * A harness that passes the self-check by itself, so that a test's own harness is given only the
 * turns the test is about.
 */
export function answeringChecks(factory: HarnessFactory): HarnessFactory {
  const answering: HarnessFactory = (settings) => {
    const harness = factory(settings);
    return {
      continueConversation: (request) => harness.continueConversation(request),
      runJob: async (request) => {
        if (request.message === "Reply with the single word OK.") return { text: "OK", resume: "" };
        if (request.message.startsWith("Use any tool you have to read the file ")) {
          return { text: "NONE", resume: "" };
        }
        return harness.runJob(request);
      },
    };
  };
  return Object.assign(answering, { removeTurnDirectories: factory.removeTurnDirectories });
}

/**
 * A Bumbo on the fake door, its start's self-check over, closed and its door checked when the test
 * ends. The self-check's turns reach the harness only when `answersChecks` is false.
 */
export async function start(
  homeDir: string,
  clock: FakeClock,
  {
    door = fakeDoor(),
    settings,
    harness = fakeHarness(),
    harnessFactory = () => harness,
    // Directories that are not there, so that the prune finds nothing of anyone's.
    sessions = {
      claudeCode: join(homeDir, "sessions", "claude-code"),
      opencode: join(homeDir, "sessions", "opencode"),
    },
    // Made by the self-check, beside the home and not in it.
    state = `${homeDir}-state`,
    release = { tag: "dev", commit: "0000000" },
    // A link that is not there: a checkout, which no update can be begun on.
    current = `${homeDir}-current`,
    service = fakeUnits().service,
    // A GitHub that has published nothing, so that no test reaches the real one.
    github = () => ({
      latest: async () => undefined,
      commitOf: async () => undefined,
      files: async () => new Map(),
    }),
    // A host that nothing is wrong with, and which has no files of the install's.
    host = { installFiles: [], fault: () => undefined },
    answersChecks = true,
  }: {
    door?: FakeDoor;
    settings?: BumboOptions["settings"];
    harness?: ReturnType<typeof fakeHarness>;
    harnessFactory?: BumboOptions["harnessFactory"];
    sessions?: BumboOptions["sessions"];
    state?: BumboOptions["state"];
    release?: BumboOptions["release"];
    current?: BumboOptions["current"];
    service?: BumboOptions["service"];
    github?: BumboOptions["github"];
    host?: BumboOptions["host"];
    answersChecks?: boolean;
  } = {},
) {
  doors.add(door);
  door.now = clock.now;
  const bumbo = await startBumbo({
    homeDir,
    // The fake door takes any id.
    checkIds: () => {},
    door: () => door,
    harnessFactory: answersChecks ? answeringChecks(harnessFactory) : harnessFactory,
    clock,
    settings,
    sessions,
    state,
    release,
    current,
    service,
    github,
    host,
  });
  running.push(bumbo);
  await bumbo.checked;
  return { bumbo, door, harness };
}

/**
 * Daniel says `text` in `#chat`, or in a thread, and this waits for the answer. It returns the
 * thread the answer is in.
 */
export async function say(door: FakeDoor, text: string, threadId?: string): Promise<string> {
  const { ref } = await door.raise({ kind: "message", userId: DANIEL, text, threadId });
  if (threadId !== undefined) return threadId;
  const reply = door.calls.findLast(({ name }) => name === "reply");
  if (!ref || !reply) throw new Error(`Nothing answered ${text}`);
  return String(reply.args[0]);
}

/** Puts items on the to-do as of `time`, before any Bumbo runs. */
export function addAt(home: string, time: string, texts: string[]): void {
  openTodo(openHome(home), () => new Date(time)).add(texts);
}

export const texts = (messages: { text: string }[]): string[] => messages.map(({ text }) => text);

/** The activity log of a home whose Bumbo is closed. */
export function activity(home: string) {
  const db = new DatabaseSync(join(home, "store", "bumbo.db"));
  const rows = db.prepare("SELECT at, kind, detail FROM activity ORDER BY id").all();
  db.close();
  return rows.map(({ at, kind, detail }) => ({ at, kind, detail: JSON.parse(String(detail)) }));
}
