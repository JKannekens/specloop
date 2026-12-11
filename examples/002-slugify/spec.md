# Feature Specification: Slugify

**Feature Branch**: `002-slugify`

**Created**: 2026-12-11

**Status**: Ready

**Input**: User description: "Turn titles into URL-safe slugs"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Make a slug (Priority: P1)

A writer turns a post title into a slug for its URL.

**Why this priority**: Every post URL depends on it.

**Independent Test**: Can be fully tested by calling slugify on sample titles.

**Acceptance Scenarios**:

1. **Given** the text "Hello World", **When** slugify is called, **Then** it returns "hello-world"
2. **Given** text with repeated spaces or symbols such as "a  --  b!", **When** slugify is called, **Then** consecutive separators collapse into one dash and it returns "a-b"
3. **Given** an empty string, **When** slugify is called, **Then** it returns an empty string

---

### Edge Cases

- What happens when the text has accented letters like "Café"?

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: System MUST output only lowercase letters a-z, digits 0-9 and single dashes
- **FR-002**: System MUST never start or end a slug with a dash

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Slugifying 10,000 titles takes under 100 ms

## Assumptions

- Accented letters are converted to their unaccented form ("é" becomes "e")
