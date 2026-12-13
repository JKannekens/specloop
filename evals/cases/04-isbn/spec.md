# Feature Specification: ISBN Check

**Feature Branch**: `eval-04-isbn`

**Created**: 2026-12-13

**Status**: Ready

**Input**: User description: "Catch typos in ISBNs when librarians add books, and store everything as ISBN-13"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Validate an ISBN (Priority: P1)

A librarian types an ISBN when adding a book, and the form rejects ones with a typo.

**Why this priority**: Wrong ISBNs break catalogue lookups.

**Independent Test**: Can be fully tested by calling isValidIsbn on sample strings.

**Acceptance Scenarios**:

1. **Given** the ISBN-13 "978-0-306-40615-7", **When** isValidIsbn is called, **Then** it returns true
2. **Given** the ISBN-10 "0-306-40615-2", **When** isValidIsbn is called, **Then** it returns true
3. **Given** an ISBN-10 whose check character is X, such as "0-8044-2957-X" or "0-8044-2957-x", **When** isValidIsbn is called, **Then** it returns true
4. **Given** an ISBN with one wrong digit such as "978-0-306-40615-8" or "0-306-40615-3", **When** isValidIsbn is called, **Then** it returns false
5. **Given** text with the wrong number of digits or other characters, such as "12345", "978-0-306-40615-7a" or "", **When** isValidIsbn is called, **Then** it returns false

---

### User Story 2 - Convert to ISBN-13 (Priority: P2)

The catalogue stores every book under its ISBN-13, so older ISBN-10s are converted on import.

**Why this priority**: Only needed for older books.

**Independent Test**: Can be fully tested by calling toIsbn13 on sample ISBN-10s.

**Acceptance Scenarios**:

1. **Given** the ISBN-10 "0-306-40615-2", **When** toIsbn13 is called, **Then** it returns "9780306406157"
2. **Given** text that is not a valid ISBN-10, including a valid ISBN-13, **When** toIsbn13 is called, **Then** it throws an error

---

### Edge Cases

- X anywhere other than the last character of an ISBN-10 makes it invalid: "0-8044-X957-2" returns false.
- An ISBN-13 never contains X: "978-0-306-40615-X" returns false.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Hyphens and spaces MUST be ignored wherever they appear; any other character besides digits and a final X makes the ISBN invalid
- **FR-002**: An ISBN-10 is 10 characters: 9 digits then a digit or X (meaning 10). It is valid when the sum of each value times its weight, with weights 10 down to 1, is divisible by 11
- **FR-003**: An ISBN-13 is 13 digits. It is valid when the sum of the digits with weights alternating 1 and 3, starting with 1, is divisible by 10
- **FR-004**: toIsbn13 MUST return 13 digits with no separators: "978", the first 9 digits of the ISBN-10, and a new check digit computed as in FR-003
