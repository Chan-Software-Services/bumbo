import { execFileSync } from "node:child_process";

const BUMBO = { name: "Bumbo", email: "bumbo@localhost" };

/**
 * Runs git in the home as Bumbo, without the machine's or the user's configuration, so that no
 * signing, hook or line-ending setting reaches the home's history.
 */
export function git(dir: string, ...args: string[]): string {
  // Git takes the repository from GIT_* variables, when set, over the working directory.
  const inherited = Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"));
  return execFileSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...Object.fromEntries(inherited),
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      // Git's default leaves a new commit's loose objects to be lost in a power cut.
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "core.fsync",
      GIT_CONFIG_VALUE_0: "committed",
      GIT_AUTHOR_NAME: BUMBO.name,
      GIT_AUTHOR_EMAIL: BUMBO.email,
      GIT_COMMITTER_NAME: BUMBO.name,
      GIT_COMMITTER_EMAIL: BUMBO.email,
    },
  });
}

/** Commits what differs under these paths, and nothing when nothing does. */
export function commit(dir: string, message: string, paths: string[]): void {
  git(dir, "add", "--all", "--", ...paths);
  if (git(dir, "status", "--porcelain", "--", ...paths) === "") return;
  git(dir, "commit", "--quiet", "--message", message, "--", ...paths);
}
