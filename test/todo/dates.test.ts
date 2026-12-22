import { describe, expect, it } from "vitest";
import { dayIn, parseDate } from "../../src/todo/dates.ts";

// Friday 2026-12-18.
const TODAY = "2026-12-18";

describe("reading a date", () => {
  it.each([
    ["2026-12-19", "2026-12-19"],
    ["2027-03-14", "2027-03-14"],
    ["tomorrow", "2026-12-19"],
    [" Tomorrow ", "2026-12-19"],
    ["12-19", "2026-12-19"],
    ["12-31", "2026-12-31"],
    ["01-02", "2027-01-02"],
    ["12-17", "2027-12-17"],
    ["saturday", "2026-12-19"],
    ["Mon", "2026-12-21"],
    ["thursday", "2026-12-24"],
    ["friday", "2026-12-25"],
  ])("reads %j as %s", (written, day) => {
    expect(parseDate(written, TODAY)).toBe(day);
  });

  it("finds the next 29 February", () => {
    expect(parseDate("02-29", "2027-06-01")).toBe("2028-02-29");
  });

  it.each(["2026-12-18", "2026-12-01", "2025-12-25", "12-18"])(
    "wants %j after today",
    (written) => {
      expect(() => parseDate(written, TODAY)).toThrow("Pick a day after today.");
    },
  );

  it.each(["", "soon", "next week", "2027-02-30", "13-01", "12/19", "19", "fri day"])(
    "says how to write a date when it cannot read %j",
    (written) => {
      expect(() => parseDate(written, TODAY)).toThrow(
        "I can't read that day: use YYYY-MM-DD, MM-DD, tomorrow or a weekday.",
      );
    },
  );
});

describe("the day in a zone", () => {
  // Los Angeles moves its clocks on 2027-03-14, so from then its day starts an hour sooner by UTC.
  it.each([
    ["2027-03-14T07:59:00Z", "America/Los_Angeles", "2027-03-13"],
    ["2027-03-14T08:00:00Z", "America/Los_Angeles", "2027-03-14"],
    ["2027-03-15T06:59:00Z", "America/Los_Angeles", "2027-03-14"],
    ["2027-03-15T07:00:00Z", "America/Los_Angeles", "2027-03-15"],
    ["2027-03-13T15:59:00Z", "Asia/Taipei", "2027-03-13"],
    ["2027-03-13T16:00:00Z", "Asia/Taipei", "2027-03-14"],
    ["2027-03-14T16:00:00Z", "Asia/Taipei", "2027-03-15"],
  ])("at %s in %s is %s", (time, zone, day) => {
    expect(dayIn(zone, new Date(time))).toBe(day);
  });
});

// Noon on a day of March 2027 in each zone, an hour either way in Los Angeles.
describe.each([
  ["Asia/Taipei", "04"],
  ["America/Los_Angeles", "20"],
])("dates in %s across 2027-03-14", (zone, hour) => {
  const today = (day: number) => dayIn(zone, new Date(`2027-03-${day}T${hour}:00:00Z`));

  it("reads them from the zone's today", () => {
    expect(parseDate("tomorrow", today(13))).toBe("2027-03-14");
    expect(parseDate("03-14", today(13))).toBe("2027-03-14");
    expect(parseDate("sunday", today(13))).toBe("2027-03-14");
    expect(parseDate("tomorrow", today(14))).toBe("2027-03-15");
    expect(parseDate("sunday", today(14))).toBe("2027-03-21");
    expect(parseDate("03-14", today(15))).toBe("2028-03-14");
  });

  it.each(["2027-03-14", "03-14", "2027-03-13"])("refuses %s on the 14th", (written) => {
    expect(() => parseDate(written, today(14))).toThrow("Pick a day after today.");
  });
});
