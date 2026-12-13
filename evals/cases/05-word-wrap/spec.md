# Feature Specification: Word Wrap

**Feature Branch**: `eval-05-word-wrap`

**Created**: 2026-12-13

**Status**: Ready

**Input**: User description: "Wrap long text to a fixed width for plain-text emails"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Wrap text to a width (Priority: P1)

A newsletter tool wraps paragraphs so plain-text emails read well in any mail client.

**Why this priority**: Plain-text emails are unreadable without it.

**Independent Test**: Can be fully tested by calling wrap on sample text and widths.

**Acceptance Scenarios**:

1. **Given** the text "The quick brown fox" and width 9, **When** wrap is called, **Then** it returns "The quick\nbrown fox"
2. **Given** a word longer than the width, such as "abcdefghij" with width 4, **When** wrap is called, **Then** the word is split into pieces of the width and it returns "abcd\nefgh\nij"
3. **Given** text that already has line breaks, such as "a b\n\nc d" with width 80, **When** wrap is called, **Then** the existing line breaks and the empty line are kept and it returns "a b\n\nc d"
4. **Given** a width below 1 or a width that is not a whole number, **When** wrap is called, **Then** it throws a RangeError

---

### Edge Cases

- An empty string returns an empty string.
- A long word that follows other words starts on a new line before it is split: "hi abcdefgh" with width 4 returns "hi\nabcd\nefgh".
- The last piece of a split word can share its line with the words after it: "abcdefghij k" with width 4 returns "abcd\nefgh\nij k".
- A line that contains only spaces becomes an empty line.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: No output line may be longer than the width
- **FR-002**: Lines break between words, and no output line starts or ends with a space
- **FR-003**: Words are packed greedily: each line takes as many of the next words as fit
- **FR-004**: Within a line of the input, a run of spaces between words becomes one space
- **FR-005**: Each line of the input is wrapped on its own; line breaks in the input are always kept

## Assumptions

- Width counts characters. Only spaces separate words; other whitespace is treated as part of a word.
