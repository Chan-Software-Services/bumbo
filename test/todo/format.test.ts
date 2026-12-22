import { describe, expect, it } from "vitest";
import { DayFileError, parseDayFile, writeDayFile } from "../../src/todo/format.ts";

const FULL = `# To-do: Fri 2026-12-18

Day: 2026-12-18
Zone: Asia/Taipei
Next: 34

## Open

- [ ] 4. Oil the gate · since 2026-12-12 · kept 2026-12-15
- [ ] 33. order: Birdseed · since 2026-12-18

## Dated

- [>] 31. Email the choir · since 2026-12-11 · until 2026-12-29

## Done

- [x] 22. Press the leaves · since 2026-12-15 · done 2026-12-18

## Dropped

- [-] 27. Glue · since 2026-12-16 · kept 2026-12-17 · dropped 2026-12-18
`;

const EMPTY = `# To-do: Fri 2026-12-18

Day: 2026-12-18
Zone: America/Vancouver
Next: 1

## Open

## Dated

## Done

## Dropped
`;

describe("the day file grammar", () => {
  it("round-trips a file with every section byte for byte", () => {
    expect(writeDayFile(parseDayFile(FULL))).toBe(FULL);
  });

  it("round-trips a file with every section empty", () => {
    expect(writeDayFile(parseDayFile(EMPTY))).toBe(EMPTY);
  });

  it("reads each item with its state and its days", () => {
    expect(parseDayFile(FULL)).toEqual({
      day: "2026-12-18",
      zone: "Asia/Taipei",
      next: 34,
      items: [
        {
          number: 4,
          text: "Oil the gate",
          state: "open",
          since: "2026-12-12",
          kept: "2026-12-15",
        },
        { number: 33, text: "order: Birdseed", state: "open", since: "2026-12-18" },
        {
          number: 31,
          text: "Email the choir",
          state: "dated",
          since: "2026-12-11",
          until: "2026-12-29",
        },
        {
          number: 22,
          text: "Press the leaves",
          state: "done",
          since: "2026-12-15",
          done: "2026-12-18",
        },
        {
          number: 27,
          text: "Glue",
          state: "dropped",
          since: "2026-12-16",
          kept: "2026-12-17",
          dropped: "2026-12-18",
        },
      ],
    });
  });

  // Each case replaces one part of the full file; the line is where a reader must look.
  it.each([
    ["a title that is not the day's", "Fri 2026-12-18", "Sat 2026-12-18", 1],
    ["a first line that is no title", "# To-do: ", "My list ", 1],
    ["a file that is something else", FULL, "not a day file\n", 1],
    ["a day that does not exist", "Day: 2026-12-18", "Day: 2026-02-30", 3],
    ["an unknown zone", "Asia/Taipei", "Asia/Nowhere", 4],
    ["a missing next number", "Next: 34", "Next: many", 5],
    ["a missing section", "## Dated\n\n", "", 12],
    [
      "an item with no since",
      "Oil the gate · since 2026-12-12 · kept 2026-12-15",
      "Oil the gate",
      9,
    ],
    ["a ticked box left under Open", "- [ ] 33.", "- [x] 33.", 10],
    ["a day that does not exist on an item", "until 2026-12-29", "until 2026-13-29", 14],
    ["a number used twice", "- [x] 22.", "- [x] 4.", 18],
    ["a number not below Next", "- [ ] 33.", "- [ ] 34.", 10],
    ["a separator inside a text", "Oil the gate", "Oil the gate · hall", 9],
    ["a text over 200 characters", "Oil the gate", "x".repeat(201), 9],
    ["a blank line too many", "\n## Done", "\n\n## Done", 16],
    ["Windows line endings", "Zone: Asia/Taipei\n", "Zone: Asia/Taipei\r\n", 4],
    ["no newline at the end", "dropped 2026-12-18\n", "dropped 2026-12-18", 22],
    ["a line after the end", "dropped 2026-12-18\n", "dropped 2026-12-18\n\nmore\n", 23],
  ])("names the line of %s", (_name, from, to, line) => {
    expect(FULL).toContain(from);
    let thrown: unknown;
    try {
      parseDayFile(FULL.replace(from, to));
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(DayFileError);
    expect(thrown).toMatchObject({ line, reason: expect.stringMatching(/\S/) });
  });
});
