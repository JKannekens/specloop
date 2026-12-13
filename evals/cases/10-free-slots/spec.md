# Feature Specification: Free Time Slots

**Feature Branch**: `eval-10-free-slots`

**Created**: 2026-12-13

**Status**: Ready

**Input**: User description: "Show people the free time in their working day so others can book meetings"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Find free time (Priority: P1)

A booking page shows the gaps between someone's meetings within their working hours.

**Why this priority**: It is the core of the booking page.

**Independent Test**: Can be fully tested by calling freeSlots with meetings and working hours.

**Acceptance Scenarios**:

1. **Given** working hours 09:00 to 17:00 and one meeting from 10:00 to 11:00, **When** freeSlots is called, **Then** it returns 09:00 to 10:00 and 11:00 to 17:00
2. **Given** working hours 09:00 to 17:00 and overlapping meetings listed out of order, 10:30 to 11:00 and then 10:00 to 12:00, **When** freeSlots is called, **Then** they count as one busy block and it returns 09:00 to 10:00 and 12:00 to 17:00
3. **Given** working hours 09:00 to 17:00 and meetings that touch, 10:00 to 11:00 and 11:00 to 12:00, **When** freeSlots is called, **Then** no empty slot is returned between them and it returns 09:00 to 10:00 and 12:00 to 17:00
4. **Given** working hours 09:00 to 10:15, one meeting from 09:15 to 09:45 and a minimum of 30 minutes, **When** freeSlots is called, **Then** the 15-minute gap is left out and it returns only 09:45 to 10:15
5. **Given** working hours 09:00 to 17:00 and a meeting from 08:00 to 09:30 that starts before them, **When** freeSlots is called, **Then** only the part inside working hours counts and it returns 09:30 to 17:00

---

### User Story 2 - Reject bad times (Priority: P2)

Calendar data is sometimes malformed, and the page should fail loudly rather than show wrong slots.

**Why this priority**: Prevents silent double bookings.

**Independent Test**: Can be fully tested by calling freeSlots with invalid input.

**Acceptance Scenarios**:

1. **Given** a time not written as HH:MM with hours 00 to 23 and minutes 00 to 59, such as "9:00", "24:00", "12:60" or "noon", **When** freeSlots is called, **Then** it throws a RangeError
2. **Given** a meeting or working hours whose end is not after its start, **When** freeSlots is called, **Then** it throws a RangeError
3. **Given** a minimum that is not a whole number of at least 1, **When** freeSlots is called, **Then** it throws a RangeError

---

### Edge Cases

- With no meetings, the whole of the working hours is one free slot.
- Meetings that cover all of the working hours leave no free slots.
- Meetings entirely outside working hours are ignored.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Free slots MUST be returned sorted by start time, never overlap, and lie within working hours
- **FR-002**: Meetings may be given in any order and may overlap or contain each other
- **FR-003**: A gap exactly as long as the minimum is included; the minimum defaults to 1 minute
- **FR-004**: Times in the result MUST be written as HH:MM with leading zeros
- **FR-005**: Every meeting is validated, even ones outside working hours

## Key Entities

- **Slot**: An object with a start and an end time, both strings in HH:MM form. The start is included and the end is not.
