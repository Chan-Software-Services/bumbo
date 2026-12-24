import { join } from "node:path";

/** Where Bumbo keeps things under `root`, its user's home directory. */
export function pathsOf(root: string) {
  const state = join(root, "app/state");
  return {
    root,
    home: join(root, "home"),
    secrets: join(root, ".config/bumbo/secrets.env"),
    runtime: join(root, "app/runtime"),
    state,
    turns: join(state, "turns"),
    sessions: {
      claudeCode: join(root, ".claude/projects"),
      opencode: join(root, ".local/share/bumbo/opencode"),
    },
  };
}

export type Paths = ReturnType<typeof pathsOf>;
