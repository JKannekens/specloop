# Implementation Plan: Free Time Slots

## Technical Context

- Language: TypeScript (ES modules), Node 22
- Testing: vitest
- No runtime dependencies

## Public interface

`src/index.ts` exports exactly:

```ts
export interface Slot {
  start: string; // "HH:MM"
  end: string; // "HH:MM"
}

export function freeSlots(meetings: Slot[], workingHours: Slot, minMinutes?: number): Slot[];
```

Tests import them with `import { freeSlots } from "../src/index.js";` and compare results with `toEqual`, e.g. `[{ start: "09:00", end: "10:00" }]`.

## Approach

1. Convert every time to minutes since midnight, validating as you go.
2. Sort meetings by start and sweep with a cursor that starts at the opening time; each meeting that starts after the cursor leaves a gap, then the cursor moves to the later of itself and the meeting's end.
3. Keep gaps that are at least minMinutes long, clipped to working hours, and convert back to HH:MM.
