# Feature Specification: Formula Evaluator

**Feature Branch**: `eval-11-expressions`

**Created**: 2026-12-13

**Status**: Ready

**Input**: User description: "Let users type pricing formulas like rate * hours + 50 and show them exactly where a formula is wrong"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Calculate a formula (Priority: P1)

A pricing screen lets staff type arithmetic formulas, and computes them with the usual rules of arithmetic.

**Why this priority**: The screen is useless without correct arithmetic.

**Independent Test**: Can be fully tested by calling evaluate on sample formulas.

**Acceptance Scenarios**:

1. **Given** the formula "2 + 3 * 4", **When** evaluate is called, **Then** it returns 14 because multiplication comes before addition
2. **Given** the formula "(2 + 3) * 4", **When** evaluate is called, **Then** it returns 20
3. **Given** the formula "7 - 2 - 1", **When** evaluate is called, **Then** it returns 4 because subtraction and division group from the left, and "8 / 4 / 2" returns 1
4. **Given** the formula "2 ^ 3 ^ 2", **When** evaluate is called, **Then** it returns 512 because powers group from the right
5. **Given** the formula "-2 ^ 2", **When** evaluate is called, **Then** it returns -4 because a power binds tighter than a leading minus
6. **Given** the formula "10 / 4", **When** evaluate is called, **Then** it returns 2.5

---

### User Story 2 - Use named values (Priority: P2)

Formulas refer to named values such as rate and hours, supplied by the screen.

**Why this priority**: Most real formulas use at least one named value.

**Independent Test**: Can be fully tested by calling evaluate with a variables object.

**Acceptance Scenarios**:

1. **Given** the formula "rate * hours" with rate 25 and hours 8, **When** evaluate is called, **Then** it returns 200
2. **Given** the formula "x + 1" where x is not supplied, **When** evaluate is called, **Then** it throws an ExpressionError whose position is 0 and whose message contains the name x

---

### User Story 3 - Point at mistakes (Priority: P2)

When a formula is wrong, the screen highlights the exact character where the problem is.

**Why this priority**: Staff can't fix formulas without knowing where they are wrong.

**Independent Test**: Can be fully tested by calling evaluate on broken formulas and checking the error position.

**Acceptance Scenarios**:

1. **Given** the formula "1 / 0", **When** evaluate is called, **Then** it throws an ExpressionError whose position is 2, the index of the "/"
2. **Given** the formula "2 + * 3", **When** evaluate is called, **Then** it throws an ExpressionError whose position is 4, the index of the unexpected "*"
3. **Given** the formula "(1 + 2", **When** evaluate is called, **Then** it throws an ExpressionError whose position is 6, the length of the formula, because it ended too early
4. **Given** an empty formula "", **When** evaluate is called, **Then** it throws an ExpressionError whose position is 0
5. **Given** the formula "2 $ 3" with a character that is not allowed, **When** evaluate is called, **Then** it throws an ExpressionError whose position is 2

---

### Edge Cases

- There is no implicit multiplication: "2(3)" throws an ExpressionError at position 1.
- A leading minus may repeat: "--3" returns 3.
- The exponent of a power may start with a minus: "2 ^ -1" returns 0.5.
- An extra closing parenthesis is an error: "1 + 2)" throws an ExpressionError at position 5.
- Only supplied names are defined, so names like toString or constructor are unknown unless supplied.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Numbers are one or more digits with an optional fractional part, such as 3 or 3.25; forms like .5, 5. and 1e3 are not numbers
- **FR-002**: Names start with a letter or underscore, followed by letters, digits or underscores
- **FR-003**: Whitespace between tokens is ignored
- **FR-004**: The operators are + - * / ^ and parentheses; minus may also be written before a value, any number of times; there is no leading plus
- **FR-005**: From lowest to highest precedence: + and - (grouping left to right), * and / (left to right), leading minus, ^ (right to left)
- **FR-006**: An ExpressionError's position is the 0-based index of the first character of the token where the problem was found, or the length of the formula if it ended too early
- **FR-007**: Division by zero is an error at the position of its "/"

## Assumptions

- Each broken formula in practice has one problem, so the order in which several problems would be reported does not matter.
