import { describe, expect, it } from "vitest";
import { DayFileError, parseDayFile, writeDayFile } from "../../src/todo/format.ts";

const FULL = `# To-do: Fri 2026-12-18

Day: 2026-12-18
Zone: Asia/Taipei
Next: 19

## Open

- [ ] 1. Vacuum · since 2026-12-13 · kept 2026-12-16
- [ ] 18. buy: Conditioner · since 2026-12-18

## Dated

- [>] 9. Call the dentist · since 2026-12-14 · until 2026-12-27

## Done

- [x] 3. Pack for the trip · since 2026-12-17 · done 2026-12-18

## Dropped

- [-] 15. Rice · since 2026-12-17 · kept 2026-12-17 · dropped 2026-12-18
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
      next: 19,
      items: [
        {
          number: 1,
          text: "Vacuum",
          state: "open",
          since: "2026-12-13",
          kept: "2026-12-16",
        },
        { number: 18, text: "buy: Conditioner", state: "open", since: "2026-12-18" },
        {
          number: 9,
          text: "Call the dentist",
          state: "dated",
          since: "2026-12-14",
          until: "2026-12-27",
        },
        {
          number: 3,
          text: "Pack for the trip",
          state: "done",
          since: "2026-12-17",
          done: "2026-12-18",
        },
        {
          number: 15,
          text: "Rice",
          state: "dropped",
          since: "2026-12-17",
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
    ["a missing next number", "Next: 19", "Next: many", 5],
    ["a missing section", "## Dated\n\n", "", 12],
    ["an item with no since", "Vacuum · since 2026-12-13 · kept 2026-12-16", "Vacuum", 9],
    ["a ticked box left under Open", "- [ ] 18.", "- [x] 18.", 10],
    ["a day that does not exist on an item", "until 2026-12-27", "until 2026-13-27", 14],
    ["a number used twice", "- [x] 3.", "- [x] 1.", 18],
    ["a number not below Next", "- [ ] 18.", "- [ ] 19.", 10],
    ["a separator inside a text", "Vacuum", "Vacuum · hall", 9],
    ["a text over 200 characters", "Vacuum", "x".repeat(201), 9],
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
