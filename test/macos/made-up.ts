// What a made-up release runs with, in place of Discord and of a model: a door that is always there,
// and a harness that passes the self-check, or that spoils the database and fails it.
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Surroundings } from "../../src/cli/main.ts";
import { pathsOf } from "../../src/cli/paths.ts";
import { fakeDoor } from "../../src/door/fake.ts";
import { HarnessError } from "../../src/harness/port.ts";
import { thisHost } from "../../src/host/this-host.ts";

const paths = pathsOf(homedir());

/** Starts a program in a process group of its own, as a turn of a real harness does. */
function startLeftover(): void {
  const program = spawn("/bin/sleep", ["86400"], { detached: true, stdio: "ignore" });
  if (program.pid === undefined) throw new Error("The program did not start");
  // Else this process would wait for its end when the service is stopped.
  program.unref();
  thisHost().groups(paths.groups.run).started(program.pid);
}

/** Leaves a table in the database that the release before it does not have. */
function spoilDatabase(): void {
  const db = new DatabaseSync(join(paths.home, "store/bumbo.db"), { timeout: 5000 });
  db.exec("CREATE TABLE IF NOT EXISTS spoiled (at TEXT)");
  db.close();
  console.log("The made-up release spoiled the database.");
}

export function madeUp(passes: boolean): Partial<Surroundings> {
  // Before the service opens the database, since it then holds it alone.
  if (!passes && process.argv[2] === "run") spoilDatabase();
  return {
    door: () => {
      startLeftover();
      return fakeDoor();
    },
    harnessFactory: () => ({
      continueConversation: () => Promise.reject(new HarnessError("unavailable")),
      runJob: async ({ message }) => {
        if (!passes) throw new HarnessError("unavailable");
        return { text: message.startsWith("Reply with") ? "OK" : "NONE", resume: "" };
      },
    }),
  };
}
