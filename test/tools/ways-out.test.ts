import { expect, test } from "vitest";
import { WAYS_OUT } from "../../src/tools/ways-out.ts";

// A session that reads outside text must have no way to send anything out. Adding one is a reviewed
// change: it takes a line in an ADR, and this test names it.
test("a session has no way out", () => {
  expect(WAYS_OUT).toEqual([]);
});
