// Every area of the home, in the order INDEX.md lists them. A new one gets its line here.
const AREAS = [
  ["INDEX.md", "this index, brought up to date by Bumbo at every start."],
  ["SOUL.md", "Bumbo's voice, Daniel's to edit; the install wrote the first one."],
  ["settings/", "`bumbo.json`, the settings: Daniel's to edit, and written by Bumbo's commands."],
  [
    "todo/",
    "the to-do, one file a day, the latest holding every live item: written by Bumbo's engine, " +
      "and Daniel's hand edit is kept when it parses.",
  ],
  ["store/", "the engine's state (`bumbo.db`): written by the engine only, and not kept in git."],
  ["playbooks/", "empty for now: nothing writes here yet."],
  ["triggers/", "empty for now: the three time triggers are built in."],
] as const;

export const DIRECTORIES: string[] = AREAS.map(([path]) => path).filter((path) =>
  path.endsWith("/"),
);

export function indexText(): string {
  const lines = AREAS.map(([path, holds]) => `- \`${path}\`: ${holds}`);
  return `# Bumbo's home\n\nOne line for each area.\n\n${lines.join("\n")}\n`;
}
