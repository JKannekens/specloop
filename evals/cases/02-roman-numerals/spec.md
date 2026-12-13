# Feature Specification: Roman Numerals

**Feature Branch**: `eval-02-roman-numerals`

**Created**: 2026-12-13

**Status**: Ready

**Input**: User description: "Convert between numbers and Roman numerals for chapter headings"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Write a number as a Roman numeral (Priority: P1)

An editor turns chapter numbers into Roman numerals for headings.

**Why this priority**: Headings are the main use.

**Independent Test**: Can be fully tested by calling toRoman on sample numbers.

**Acceptance Scenarios**:

1. **Given** the number 1994, **When** toRoman is called, **Then** it returns "MCMXCIV"
2. **Given** the numbers 4, 9, 40 and 900, **When** toRoman is called, **Then** it uses subtractive notation and returns "IV", "IX", "XL" and "CM"
3. **Given** a number outside 1 to 3999 such as 0, -5 or 4000, or a non-integer such as 2.5, **When** toRoman is called, **Then** it throws a RangeError

---

### User Story 2 - Read a Roman numeral (Priority: P2)

An importer reads Roman numerals from old documents back into numbers.

**Why this priority**: Needed for imports, which are less frequent than headings.

**Independent Test**: Can be fully tested by calling fromRoman on sample strings.

**Acceptance Scenarios**:

1. **Given** the text "MMXXVI", **When** fromRoman is called, **Then** it returns 2026
2. **Given** a numeral in lowercase such as "xiv", **When** fromRoman is called, **Then** it returns 14
3. **Given** text that is not a numeral in standard form, such as "IIII", "VV", "IC", "MMMM" or "ABC", **When** fromRoman is called, **Then** it throws a SyntaxError

---

### Edge Cases

- An empty string is not a numeral, so fromRoman throws a SyntaxError.
- Spaces are not allowed anywhere: " XII " throws a SyntaxError.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: toRoman MUST accept the integers 1 to 3999 and nothing else
- **FR-002**: fromRoman MUST accept exactly the strings toRoman produces, ignoring letter case, so fromRoman(toRoman(n)) equals n for every n from 1 to 3999
- **FR-003**: toRoman MUST return uppercase letters

## Assumptions

- Standard form uses I, V, X, L, C, D and M, at most three of the same letter in a row, and only the subtractive pairs IV, IX, XL, XC, CD and CM.
