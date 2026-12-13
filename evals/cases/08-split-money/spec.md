# Feature Specification: Split Money

**Feature Branch**: `eval-08-split-money`

**Created**: 2026-12-13

**Status**: Ready

**Input**: User description: "Split a bill between people, evenly or by shares, without losing or inventing a cent"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Split a bill evenly (Priority: P1)

Friends split a restaurant bill evenly, and the amounts must add up to the bill.

**Why this priority**: The most common way to split.

**Independent Test**: Can be fully tested by calling splitEvenly on sample totals.

**Acceptance Scenarios**:

1. **Given** a total of 1000 cents and 3 people, **When** splitEvenly is called, **Then** it returns 334, 333 and 333
2. **Given** a total of 1000 cents and 4 people, **When** splitEvenly is called, **Then** it returns 250 for each person
3. **Given** a number of people below 1 or not a whole number, **When** splitEvenly is called, **Then** it throws a RangeError

---

### User Story 2 - Split by shares (Priority: P1)

Housemates split rent by room size, so each person has a whole-number weight.

**Why this priority**: Needed for rent and shared costs.

**Independent Test**: Can be fully tested by calling allocate on sample totals and weights.

**Acceptance Scenarios**:

1. **Given** a total of 1000 cents and weights 70, 20 and 10, **When** allocate is called, **Then** it returns 700, 200 and 100
2. **Given** a total of 100 cents and weights 1, 1 and 1, **When** allocate is called, **Then** it returns 34, 33 and 33
3. **Given** a total of 5 cents and weights 1 and 3, **When** allocate is called, **Then** it returns 1 and 4, because the exact shares are 1.25 and 3.75 and the leftover cent goes to the larger remainder
4. **Given** a negative total of -100 cents and weights 1, 1 and 1, **When** allocate is called, **Then** it returns -34, -33 and -33
5. **Given** weights that are empty, all zero, negative or not whole numbers, **When** allocate is called, **Then** it throws a RangeError

---

### Edge Cases

- A total of 0 gives 0 to every part.
- A weight of 0 gets 0 cents: a total of 100 with weights 1, 0 and 1 returns 50, 0 and 50.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Every result MUST be a whole number of cents, and the results MUST add up exactly to the total
- **FR-002**: Each part first gets its exact share rounded down; the cents left over go one each to the parts with the largest fractional remainders, and ties go to the earlier part
- **FR-003**: A negative total is split as if it were positive, then every result is negated
- **FR-004**: splitEvenly for n people MUST return the same as allocate with n weights of 1
- **FR-005**: The total MUST be a whole number, otherwise both functions throw a RangeError

## Assumptions

- Amounts are integers in cents, well within the safe integer range.
