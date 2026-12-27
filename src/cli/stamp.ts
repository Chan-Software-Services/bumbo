// The time before each line of a log that is kept without one.
import { formatWithOptions } from "node:util";

const METHODS = ["log", "info", "debug", "warn", "error"] as const;

/**
 * Puts the time by `now` before each line that this process writes to its console, those of a
 * message of several lines too, until what it returns is called.
 */
export function stampConsole(now: () => Date): () => void {
  const plain = METHODS.map((method) => [method, console[method]] as const);
  for (const [method, write] of plain) {
    console[method] = (...said: unknown[]) => {
      const time = now().toISOString();
      const lines = formatWithOptions({ colors: false }, ...said).split("\n");
      // Given apart, so that no `%` in what is said is taken for a format again.
      write("%s", lines.map((line) => `${time} ${line}`).join("\n"));
    };
  }
  return () => {
    for (const [method, write] of plain) console[method] = write;
  };
}
