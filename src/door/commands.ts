// Every slash command Bumbo has, as the door registers it. Each one's handler is the engine's.
import type { CommandSpec } from "./port.ts";

type Option = CommandSpec["subcommands"][number]["options"][number];

const option = (name: string, description: string, more: Partial<Option> = {}): Option => ({
  name,
  description,
  type: "string",
  required: true,
  ...more,
});

const sub = (name: string, description: string, ...options: Option[]) => ({
  name,
  description,
  options,
});

const numbers = option("numbers", "The items' numbers, like 3, 5");

export const COMMANDS: CommandSpec[] = [
  {
    name: "todo",
    description: "Your to-do",
    subcommands: [
      sub("add", "Add an item", option("text", "What to do")),
      sub("done", "Mark items done", numbers),
      sub("drop", "Drop items", numbers),
      sub("keep", "Keep items, so their three days start again", numbers),
      sub(
        "date",
        "Put an item away until a day",
        option("number", "The item's number", { type: "integer" }),
        option("day", "YYYY-MM-DD, MM-DD, tomorrow or a weekday"),
      ),
      sub("list", "Show the list"),
    ],
  },
  {
    name: "zone",
    description: "Your zone",
    subcommands: [sub("set", "Set your zone", option("zone", "Like Asia/Taipei"))],
  },
  {
    name: "harness",
    description: "What will answer you in #chat (not available yet)",
    subcommands: [
      sub(
        "set",
        "Switch the harness (not available yet)",
        option("name", "The harness", { choices: ["opencode", "claude-code"] }),
      ),
    ],
  },
  {
    name: "bumbo",
    description: "Bumbo itself",
    subcommands: [
      sub("status", "Show where Bumbo stands"),
      sub("walk", "Run the walk through your home (not available yet)"),
    ],
  },
];
