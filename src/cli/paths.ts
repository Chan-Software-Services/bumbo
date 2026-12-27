import { join } from "node:path";

/** Where Bumbo keeps things under `root`, its user's home directory. */
export function pathsOf(root: string) {
  const state = join(root, "app/state");
  return {
    root,
    home: join(root, "home"),
    secrets: join(root, ".config/bumbo/secrets.env"),
    runtime: join(root, "app/runtime"),
    releases: join(root, "app/releases"),
    /** The links to the release that runs and to the one before it. */
    current: join(root, "app/current"),
    previous: join(root, "app/previous"),
    /** The link to the release that runs a supervisor, where the service manager needs one path. */
    supervisor: join(root, "app/supervisor"),
    state,
    turns: join(state, "turns"),
    /** The process groups that each job of the service manager's has started. */
    groups: { run: join(state, "groups/run"), supervise: join(state, "groups/supervise") },
    sessions: {
      claudeCode: join(root, ".claude/projects"),
      opencode: join(root, ".local/share/bumbo/opencode"),
    },
  };
}

export type Paths = ReturnType<typeof pathsOf>;
