import { expect, it } from "vitest";
import { freeSlots, type Slot } from "../src/index.js";

const s = (start: string, end: string): Slot => ({ start, end });
const day = s("09:00", "17:00");

it("US1-AS1 returns the gaps around a meeting", () => {
  expect(freeSlots([s("10:00", "11:00")], day)).toEqual([s("09:00", "10:00"), s("11:00", "17:00")]);
});

it("US1-AS2 merges overlapping meetings given in any order", () => {
  expect(freeSlots([s("10:30", "11:00"), s("10:00", "12:00")], day)).toEqual([s("09:00", "10:00"), s("12:00", "17:00")]);
  expect(freeSlots([s("14:00", "15:00"), s("10:00", "11:30"), s("11:00", "12:00")], day)).toEqual([
    s("09:00", "10:00"),
    s("12:00", "14:00"),
    s("15:00", "17:00"),
  ]);
});

it("US1-AS3 returns no empty slot between touching meetings", () => {
  expect(freeSlots([s("10:00", "11:00"), s("11:00", "12:00")], day)).toEqual([s("09:00", "10:00"), s("12:00", "17:00")]);
});

it("US1-AS4 leaves out gaps shorter than the minimum", () => {
  expect(freeSlots([s("09:15", "09:45")], s("09:00", "10:15"), 30)).toEqual([s("09:45", "10:15")]);
  expect(freeSlots([s("09:15", "09:45")], s("09:00", "10:15"), 31)).toEqual([]);
});

it("US1-AS5 counts only the part of a meeting inside working hours", () => {
  expect(freeSlots([s("08:00", "09:30")], day)).toEqual([s("09:30", "17:00")]);
  expect(freeSlots([s("16:30", "18:00")], day)).toEqual([s("09:00", "16:30")]);
});

it("US2-AS1 throws a RangeError for times not in HH:MM form", () => {
  for (const t of ["9:00", "24:00", "12:60", "noon", "", "09:00 ", "0900"]) {
    expect(() => freeSlots([s(t, "23:00")], day), t).toThrow(RangeError);
    expect(() => freeSlots([], s("00:00", t)), t).toThrow(RangeError);
  }
});

it("US2-AS2 throws a RangeError when an end is not after its start", () => {
  expect(() => freeSlots([s("11:00", "10:00")], day)).toThrow(RangeError);
  expect(() => freeSlots([s("11:00", "11:00")], day)).toThrow(RangeError);
  expect(() => freeSlots([], s("17:00", "09:00"))).toThrow(RangeError);
});

it("US2-AS3 throws a RangeError for a minimum that is not a whole number of at least 1", () => {
  for (const m of [0, -5, 1.5, Number.NaN]) expect(() => freeSlots([], day, m)).toThrow(RangeError);
});

it("EC-1 returns the whole working hours when there are no meetings", () => {
  expect(freeSlots([], day)).toEqual([day]);
});

it("EC-2 returns nothing when meetings cover the working hours", () => {
  expect(freeSlots([s("08:00", "18:00")], day)).toEqual([]);
  expect(freeSlots([s("09:00", "13:00"), s("12:00", "17:00")], day)).toEqual([]);
});

it("EC-3 ignores meetings entirely outside working hours", () => {
  expect(freeSlots([s("07:00", "08:00"), s("18:00", "19:00")], day)).toEqual([day]);
});

it("FR-001 returns sorted slots inside working hours", () => {
  const slots = freeSlots([s("15:00", "15:30"), s("09:30", "10:00"), s("12:00", "13:00")], day);
  expect(slots).toEqual([s("09:00", "09:30"), s("10:00", "12:00"), s("13:00", "15:00"), s("15:30", "17:00")]);
});

it("FR-002 handles a meeting inside another", () => {
  expect(freeSlots([s("10:00", "13:00"), s("11:00", "12:00")], day)).toEqual([s("09:00", "10:00"), s("13:00", "17:00")]);
});

it("FR-003 includes gaps exactly as long as the minimum and defaults to 1 minute", () => {
  expect(freeSlots([s("09:01", "17:00")], day)).toEqual([s("09:00", "09:01")]);
  expect(freeSlots([s("09:10", "17:00")], day, 10)).toEqual([s("09:00", "09:10")]);
});

it("FR-004 writes times with leading zeros", () => {
  expect(freeSlots([s("01:05", "02:00")], s("00:00", "03:00"))).toEqual([s("00:00", "01:05"), s("02:00", "03:00")]);
});

it("FR-005 validates meetings outside working hours too", () => {
  expect(() => freeSlots([s("10:00", "11:00"), s("18:00", "17:30")], day)).toThrow(RangeError);
});
