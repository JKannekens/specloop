# specloop eval set: cases for review

Each case is a Spec Kit feature (spec.md, plan.md, tasks.md) that specloop builds from scratch. Alongside it, hidden from specloop, are reference tests, a reference solution and mutants (buggy copies of the solution). All of it was written by Claude Opus 5.5 in this session; nothing is from a real project.

| Case | Tier | Acceptance clauses | Reference tests | Mutants | What makes it hard |
|---|---|---|---|---|---|
| [01-slugify](#01-slugify) | easy | 3 | 6 | 4 | The existing example, kept as an anchor. Accents, collapsing separators. |
| [02-roman-numerals](#02-roman-numerals) | easy | 6 | 11 | 4 | Both directions; rejecting non-standard numerals (IIII, IC) is the trap. |
| [03-durations](#03-durations) | easy | 9 | 15 | 5 | Strict parsing: unit order, repeats, bare numbers; formatting with zero units dropped. |
| [04-isbn](#04-isbn) | easy | 7 | 10 | 4 | Two checksum algorithms, X check character, separators. |
| [05-word-wrap](#05-word-wrap) | easy | 4 | 13 | 4 | Greedy packing, exact-width boundary, splitting long words, keeping line breaks. |
| [06-csv](#06-csv) | medium | 11 | 19 | 5 | Quoted fields with commas/quotes/line breaks, CRLF, trailing newline, error line numbers. |
| [07-lru-cache](#07-lru-cache) | medium | 11 | 18 | 5 | Recency rules (get/set count, has does not), TTL boundary, expired-before-evict. |
| [08-split-money](#08-split-money) | medium | 8 | 14 | 5 | Largest-remainder rounding, tie-breaks, negative totals; cents must add up. |
| [09-rate-limiter](#09-rate-limiter) | medium | 10 | 17 | 6 | Token bucket with an injected clock: fractional refill, cap, failed takes, wait time. |
| [10-free-slots](#10-free-slots) | medium | 8 | 16 | 6 | Interval sweep: unsorted, overlapping and contained meetings, clipping, minimum length. |
| [11-expressions](#11-expressions) | hard | 13 | 21 | 5 | Precedence and associativity (right-assoc ^, unary minus vs ^), exact error positions. |
| [12-cron](#12-cron) | hard | 10 | 17 | 5 | Steps/ranges/lists, the day-of-month OR day-of-week rule, leap days, impossible dates. |
| [13-json-patch](#13-json-patch) | hard | 13 | 22 | 6 | RFC 6902 ops, array insert vs replace, pointer escaping order, atomic and non-mutating. |
| [14-build-order](#14-build-order) | hard | 8 | 16 | 5 | Deterministic topological order, longest-path waves, cycle reporting, missing deps. |
| [15-semver](#15-semver) | hard | 15 | 20 | 6 | Prerelease ordering, ^ on 0.x, OR and AND parts, the npm prerelease-matching rule. |
| **Total** | | **136** | **235** | **75** | |


---

## 01-slugify

**Tier:** easy. The existing example, kept as an anchor. Accents, collapsing separators.

Files: `evals/cases/01-slugify/`

### spec.md

````markdown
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
````

### plan.md

````markdown
# Implementation Plan: Slugify

## Technical Context

- Language: TypeScript (ES modules), Node 22
- Testing: vitest
- No runtime dependencies

## Public interface

`src/index.ts` exports exactly:

```ts
export function slugify(input: string): string;
```

Tests import it with `import { slugify } from "../src/index.js";`

## Approach

1. Normalize to NFKD and strip combining marks (accents).
2. Lowercase.
3. Replace every run of characters outside `a-z0-9` with a single dash.
4. Trim leading and trailing dashes.
````

### Reference tests (hidden from specloop)

- US1-AS1 lowercases words and joins them with a dash
- US1-AS2 collapses runs of spaces and symbols into one dash
- US1-AS3 returns an empty string for an empty string
- FR-001 outputs only a-z, 0-9 and single dashes
- FR-002 never starts or ends with a dash
- EC-1 converts accented letters to their unaccented form

Full code: `evals/cases/01-slugify/reference/tests/reference.test.ts`

### Mutants (each must fail the reference tests of the clause it breaks)

- **no-collapse** (US1-AS2): Replaces each separator character with its own dash instead of collapsing runs
- **spaces-only** (US1-AS2): Only whitespace becomes a dash; symbols are kept
- **no-trim** (US1-AS2): Leading and trailing dashes are left in place
- **lowercase-last** (US1-AS1): Lowercases after stripping non a-z characters, so capital letters are lost

---

## 02-roman-numerals

**Tier:** easy. Both directions; rejecting non-standard numerals (IIII, IC) is the trap.

Files: `evals/cases/02-roman-numerals/`

### spec.md

````markdown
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
````

### plan.md

````markdown
# Implementation Plan: Roman Numerals

## Technical Context

- Language: TypeScript (ES modules), Node 22
- Testing: vitest
- No runtime dependencies

## Public interface

`src/index.ts` exports exactly:

```ts
export function toRoman(n: number): string;
export function fromRoman(text: string): number;
```

Tests import them with `import { toRoman, fromRoman } from "../src/index.js";`

Errors are the built-in `RangeError` (toRoman) and `SyntaxError` (fromRoman).

## Approach

1. toRoman: walk a table of values from 1000 (M) down to 1 (I), including the six subtractive pairs, appending symbols greedily.
2. fromRoman: uppercase the input, check it against the standard-form pattern, then sum the symbol values, subtracting a symbol that is smaller than the one after it.
````

### Reference tests (hidden from specloop)

- US1-AS1 writes 1994 as MCMXCIV
- US1-AS2 uses subtractive notation
- US1-AS3 throws a RangeError outside 1 to 3999 and for non-integers
- US2-AS1 reads MMXXVI as 2026
- US2-AS2 ignores letter case
- US2-AS3 throws a SyntaxError for text not in standard form
- EC-1 throws a SyntaxError for an empty string
- EC-2 throws a SyntaxError when there are spaces
- FR-001 accepts every integer from 1 to 3999
- FR-002 round-trips every number from 1 to 3999
- FR-003 returns uppercase letters

Full code: `evals/cases/02-roman-numerals/reference/tests/reference.test.ts`

### Mutants (each must fail the reference tests of the clause it breaks)

- **accepts-non-standard** (US2-AS3): fromRoman only checks the letters, so IIII and IC are read instead of rejected
- **upper-bound-4000** (US1-AS3): toRoman accepts 4000 and writes MMMM
- **case-sensitive** (US2-AS2): fromRoman does not uppercase its input
- **no-subtractive** (US1-AS2): toRoman writes 4 as IIII and 9 as VIIII

---

## 03-durations

**Tier:** easy. Strict parsing: unit order, repeats, bare numbers; formatting with zero units dropped.

Files: `evals/cases/03-durations/`

### spec.md

````markdown
# Feature Specification: Durations

**Feature Branch**: `eval-03-durations`

**Created**: 2026-12-13

**Status**: Ready

**Input**: User description: "Let people type timeouts like 1h30m in config files, and show durations the same way"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Read a duration (Priority: P1)

An operator writes timeouts like "1h30m" in a config file and the app reads them as seconds.

**Why this priority**: Config files can't be loaded without it.

**Independent Test**: Can be fully tested by calling parseDuration on sample strings.

**Acceptance Scenarios**:

1. **Given** the text "1h30m", **When** parseDuration is called, **Then** it returns 5400
2. **Given** the text "2d 4h" with a space between the parts, **When** parseDuration is called, **Then** it returns 187200
3. **Given** the text "90s", **When** parseDuration is called, **Then** it returns 90
4. **Given** text that is not a duration such as "", "abc", "5", "1x" or "1.5h", **When** parseDuration is called, **Then** it throws a SyntaxError
5. **Given** units out of order or repeated such as "30m1h" or "1h1h", **When** parseDuration is called, **Then** it throws a SyntaxError

---

### User Story 2 - Show a duration (Priority: P2)

A status page shows how long a job ran, in the same format people type.

**Why this priority**: Nice to have once durations can be read.

**Independent Test**: Can be fully tested by calling formatDuration on sample numbers.

**Acceptance Scenarios**:

1. **Given** 5400 seconds, **When** formatDuration is called, **Then** it returns "1h 30m"
2. **Given** 0 seconds, **When** formatDuration is called, **Then** it returns "0s"
3. **Given** 90061 seconds, **When** formatDuration is called, **Then** it returns "1d 1h 1m 1s"
4. **Given** a negative or non-integer number of seconds, **When** formatDuration is called, **Then** it throws a RangeError

---

### Edge Cases

- An amount may be larger than the next unit up: "90m" is valid and returns 5400.
- Leading and trailing spaces are ignored: " 1h " returns 3600.
- "0s" is valid and returns 0.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The units are d (86400 seconds), h (3600), m (60) and s (1), in lowercase only
- **FR-002**: Each part is a whole number (one or more digits) followed directly by its unit, with no space between them, and each unit appears at most once, in the order d, h, m, s
- **FR-003**: Parts may be separated by any number of spaces, or by none
- **FR-004**: formatDuration MUST leave out units whose amount is zero, use the largest units possible, and separate parts with one space

## Assumptions

- A number without a unit is ambiguous, so it is rejected rather than read as seconds.
````

### plan.md

````markdown
# Implementation Plan: Durations

## Technical Context

- Language: TypeScript (ES modules), Node 22
- Testing: vitest
- No runtime dependencies

## Public interface

`src/index.ts` exports exactly:

```ts
export function parseDuration(text: string): number; // seconds
export function formatDuration(seconds: number): string;
```

Tests import them with `import { parseDuration, formatDuration } from "../src/index.js";`

Errors are the built-in `SyntaxError` (parseDuration) and `RangeError` (formatDuration).

## Approach

1. parseDuration: trim, then match one regular expression with an optional group per unit in the order d, h, m, s, allowing spaces between groups. Reject an empty match.
2. formatDuration: divide by 86400, 3600, 60 and 1 in turn and join the non-zero parts.
````

### Reference tests (hidden from specloop)

- US1-AS1 reads 1h30m as 5400 seconds
- US1-AS2 allows spaces between parts
- US1-AS3 reads 90s as 90
- US1-AS4 throws a SyntaxError for text that is not a duration
- US1-AS5 throws a SyntaxError for units out of order or repeated
- US2-AS1 formats 5400 as 1h 30m
- US2-AS2 formats 0 as 0s
- US2-AS3 formats 90061 as 1d 1h 1m 1s
- US2-AS4 throws a RangeError for negative or non-integer seconds
- EC-1 allows an amount larger than the next unit up
- EC-2 ignores leading and trailing spaces
- EC-3 reads 0s as 0
- FR-001 uses 86400, 3600, 60 and 1 seconds per unit
- FR-004 uses the largest units and leaves out zero units
- FR-004 round-trips with parseDuration

Full code: `evals/cases/03-durations/reference/tests/reference.test.ts`

### Mutants (each must fail the reference tests of the clause it breaks)

- **bare-number-is-seconds** (US1-AS4): A number without a unit is read as seconds
- **no-spaces-between-parts** (US1-AS2): Parts must be written without spaces
- **any-order** (US1-AS5): Parts are summed in any order, and repeats are added up
- **keeps-zero-units** (US2-AS1): formatDuration writes every unit after the first non-zero one, including zeros
- **zero-is-empty** (US2-AS2): formatDuration(0) returns an empty string

---

## 04-isbn

**Tier:** easy. Two checksum algorithms, X check character, separators.

Files: `evals/cases/04-isbn/`

### spec.md

````markdown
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
````

### plan.md

````markdown
# Implementation Plan: ISBN Check

## Technical Context

- Language: TypeScript (ES modules), Node 22
- Testing: vitest
- No runtime dependencies

## Public interface

`src/index.ts` exports exactly:

```ts
export function isValidIsbn(text: string): boolean;
export function toIsbn13(isbn10: string): string;
```

Tests import them with `import { isValidIsbn, toIsbn13 } from "../src/index.js";`

toIsbn13 throws a plain `Error` for invalid input.

## Approach

1. Remove hyphens and spaces and uppercase the rest.
2. Check the ISBN-10 or ISBN-13 shape with a regular expression, then the checksum.
3. toIsbn13: validate as ISBN-10, prefix "978" to its first 9 digits and append the ISBN-13 check digit, (10 - sum mod 10) mod 10.
````

### Reference tests (hidden from specloop)

- US1-AS1 accepts a valid ISBN-13
- US1-AS2 accepts a valid ISBN-10
- US1-AS3 accepts X or x as the ISBN-10 check character
- US1-AS4 rejects an ISBN with one wrong digit
- US1-AS5 rejects the wrong number of digits or other characters
- US2-AS1 converts an ISBN-10 to ISBN-13
- US2-AS2 throws for anything that is not a valid ISBN-10
- EC-1 rejects X anywhere but the end of an ISBN-10
- EC-2 rejects X in an ISBN-13
- FR-001 ignores hyphens and spaces wherever they appear

Full code: `evals/cases/04-isbn/reference/tests/reference.test.ts`

### Mutants (each must fail the reference tests of the clause it breaks)

- **no-x** (US1-AS3): The ISBN-10 check character must be a digit; X is rejected
- **isbn13-length-only** (US1-AS4): An ISBN-13 is accepted when it has 13 digits, without checking the checksum
- **case-sensitive-x** (US1-AS3): A lowercase x is not accepted
- **keeps-old-check-digit** (US2-AS1): toIsbn13 prefixes 978 but keeps the ISBN-10 check character

---

## 05-word-wrap

**Tier:** easy. Greedy packing, exact-width boundary, splitting long words, keeping line breaks.

Files: `evals/cases/05-word-wrap/`

### spec.md

````markdown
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
````

### plan.md

````markdown
# Implementation Plan: Word Wrap

## Technical Context

- Language: TypeScript (ES modules), Node 22
- Testing: vitest
- No runtime dependencies

## Public interface

`src/index.ts` exports exactly:

```ts
export function wrap(text: string, width: number): string;
```

Tests import it with `import { wrap } from "../src/index.js";`

## Approach

1. Validate the width, then split the text on "\n" and wrap each line separately.
2. For a line, split on spaces, drop empty words, and build lines greedily.
3. A word longer than the width ends the current line, then is cut into pieces of the width; the last piece starts the next line.
4. Join the wrapped lines with "\n".
````

### Reference tests (hidden from specloop)

- US1-AS1 wraps at the width
- US1-AS2 splits a word longer than the width
- US1-AS3 keeps existing line breaks and empty lines
- US1-AS4 throws a RangeError for a width below 1 or not a whole number
- EC-1 returns an empty string for an empty string
- EC-2 starts a long word on a new line before splitting it
- EC-3 lets the last piece of a split word share its line
- EC-4 turns a line of only spaces into an empty line
- FR-001 never makes a line longer than the width
- FR-002 never starts or ends a line with a space
- FR-003 packs words greedily
- FR-004 collapses runs of spaces between words
- FR-005 keeps every input line break

Full code: `evals/cases/05-word-wrap/reference/tests/reference.test.ts`

### Mutants (each must fail the reference tests of the clause it breaks)

- **off-by-one** (US1-AS1): A line is broken when it would reach the width, not exceed it
- **no-split** (US1-AS2): Long words are left whole, so their line is longer than the width
- **flattens-lines** (US1-AS3): Line breaks in the input are treated as spaces
- **allows-fractional-width** (US1-AS4): A width like 2.5 is accepted

---

## 06-csv

**Tier:** medium. Quoted fields with commas/quotes/line breaks, CRLF, trailing newline, error line numbers.

Files: `evals/cases/06-csv/`

### spec.md

````markdown
# Feature Specification: CSV Import

**Feature Branch**: `eval-06-csv`

**Created**: 2026-12-13

**Status**: Ready

**Input**: User description: "Read CSV exports from spreadsheets, including quoted fields with commas and line breaks"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Read rows (Priority: P1)

An accountant uploads a CSV export and the app reads it into rows of fields.

**Why this priority**: Every import starts here.

**Independent Test**: Can be fully tested by calling parseCsv on sample text.

**Acceptance Scenarios**:

1. **Given** the text 'a,b,c\n1,2,3', **When** parseCsv is called, **Then** it returns 2 rows: 'a', 'b', 'c' and '1', '2', '3'
2. **Given** text that ends with a line break, such as 'a,b\n', **When** parseCsv is called, **Then** no empty row is added and it returns 1 row: 'a', 'b'
3. **Given** Windows line endings, such as 'a,b\r\nc,d\r\n', **When** parseCsv is called, **Then** it returns 2 rows: 'a', 'b' and 'c', 'd'
4. **Given** empty fields, such as 'a,,c' or ',', **When** parseCsv is called, **Then** they are empty strings: 1 row 'a', '', 'c' and 1 row '', ''

---

### User Story 2 - Read quoted fields (Priority: P1)

Spreadsheets quote fields that contain commas, quotes or line breaks, and the app reads them back exactly.

**Why this priority**: Real exports contain addresses and notes with commas and line breaks.

**Independent Test**: Can be fully tested by calling parseCsv on text with quoted fields.

**Acceptance Scenarios**:

1. **Given** a quoted field containing a comma, such as '"hello, world",x', **When** parseCsv is called, **Then** it returns 1 row: 'hello, world', 'x'
2. **Given** two double quotes inside a quoted field, such as '"say ""hi"""', **When** parseCsv is called, **Then** each pair becomes one double quote and it returns 1 row: 'say "hi"'
3. **Given** a line break inside a quoted field, such as '"line1\nline2",z', **When** parseCsv is called, **Then** the line break is part of the field and it returns 1 row: 'line1\nline2', 'z'
4. **Given** a quoted field that is never closed, such as 'a\n"abc', **When** parseCsv is called, **Then** it throws a CsvError whose line is 2
5. **Given** text right after a closing quote, such as '"a"b', **When** parseCsv is called, **Then** it throws a CsvError whose line is 1

---

### User Story 3 - Other delimiters (Priority: P3)

Some European exports use semicolons, so the delimiter can be chosen.

**Why this priority**: Only some exports need it.

**Independent Test**: Can be fully tested by calling parseCsv with a delimiter.

**Acceptance Scenarios**:

1. **Given** the text 'a;b\nc;d' and the delimiter ';', **When** parseCsv is called, **Then** it returns 2 rows: 'a', 'b' and 'c', 'd'
2. **Given** a delimiter that is not exactly one character, or is a double quote, '\r' or '\n', **When** parseCsv is called, **Then** it throws a RangeError

---

### Edge Cases

- An empty string returns no rows.
- An empty line in the middle is a row with one empty field: 'a\n\nb' returns 3 rows: 'a', then '', then 'b'.
- Only one line break at the very end is ignored: 'a\n\n' returns 2 rows: 'a', then ''.
- A quoted empty field is an empty string: '""' returns 1 row: ''.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Fields MUST be returned exactly as written, without trimming spaces: ' a ' stays ' a '
- **FR-002**: A field is quoted only if its first character is a quote; a quote anywhere else in an unquoted field is a normal character, so 'a"b' stays 'a"b'
- **FR-003**: Rows may have different numbers of fields
- **FR-004**: Line breaks are '\n' and '\r\n'
- **FR-005**: A closing quote MUST be followed by the delimiter, a line break or the end of the text
- **FR-006**: A CsvError's line is the 1-based line number on which the field with the problem starts, counting line breaks inside quoted fields too

## Assumptions

- Examples are written like JavaScript strings in single quotes, so '\n' is a line break and '\r' a carriage return.

## Key Entities

- **CsvError**: An Error subclass with a numeric `line` property.
````

### plan.md

````markdown
# Implementation Plan: CSV Import

## Technical Context

- Language: TypeScript (ES modules), Node 22
- Testing: vitest
- No runtime dependencies

## Public interface

`src/index.ts` exports exactly:

```ts
export class CsvError extends Error {
  readonly line: number;
}
export function parseCsv(text: string, delimiter?: string): string[][]; // delimiter defaults to ","
```

Tests import them with `import { parseCsv, CsvError } from "../src/index.js";`

## Approach

A single pass over the text, one field at a time:

1. If the field starts with a quote, read until the closing quote, turning "" into ", then require a delimiter, line break or end.
2. Otherwise read until the delimiter or a line break.
3. After a line break, end the row; if the text ends right after it, stop without adding an empty row.
4. Track the current line number for errors.
````

### Reference tests (hidden from specloop)

- US1-AS1 reads rows and fields
- US1-AS2 adds no empty row for a trailing line break
- US1-AS3 reads Windows line endings
- US1-AS4 turns empty fields into empty strings
- US2-AS1 keeps commas inside quoted fields
- US2-AS2 turns two quotes inside a quoted field into one
- US2-AS3 keeps line breaks inside quoted fields
- US2-AS4 throws a CsvError with the line of a quoted field that is never closed
- US2-AS5 throws a CsvError for text after a closing quote
- US3-AS1 uses another delimiter
- US3-AS2 throws a RangeError for an invalid delimiter
- EC-1 returns no rows for an empty string
- EC-2 reads an empty line in the middle as a row with one empty field
- EC-3 ignores only the last line break
- EC-4 reads a quoted empty field as an empty string
- FR-001 keeps spaces around fields
- FR-002 keeps quotes inside unquoted fields
- FR-003 allows rows with different numbers of fields
- FR-006 counts line breaks inside quoted fields

Full code: `evals/cases/06-csv/reference/tests/reference.test.ts`

### Mutants (each must fail the reference tests of the clause it breaks)

- **no-unescape** (US2-AS2): Two quotes inside a quoted field are kept as two quotes
- **trailing-empty-row** (US1-AS2): A line break at the end of the text adds an empty row
- **keeps-cr** (US1-AS3): Only \n ends a line, so \r stays at the end of the last field
- **line-break-ends-quote** (US2-AS3): A line break ends a quoted field
- **unclosed-is-fine** (US2-AS4): A quoted field that is never closed runs to the end of the text instead of throwing

---

## 07-lru-cache

**Tier:** medium. Recency rules (get/set count, has does not), TTL boundary, expired-before-evict.

Files: `evals/cases/07-lru-cache/`

### spec.md

````markdown
# Feature Specification: LRU Cache

**Feature Branch**: `eval-07-lru-cache`

**Created**: 2026-12-13

**Status**: Ready

**Input**: User description: "An in-memory cache for API responses that keeps the most recently used entries and can expire them"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Keep the most recently used entries (Priority: P1)

A service caches API responses in a cache of fixed size, so popular responses stay and rarely used ones are dropped.

**Why this priority**: Without a bound the cache would use unlimited memory.

**Independent Test**: Can be fully tested by setting and getting keys on a small cache.

**Acceptance Scenarios**:

1. **Given** a cache with capacity 2 holding "a" and "b", **When** "c" is set, **Then** "a" is evicted and "b" and "c" remain
2. **Given** a cache with capacity 2 where "a" was set before "b", **When** "a" is read with get and then "c" is set, **Then** "b" is evicted because "a" was used more recently
3. **Given** a cache with capacity 2 where "a" was set before "b", **When** "a" is set again with a new value and then "c" is set, **Then** "a" keeps its new value, "b" is evicted and size is 2
4. **Given** a capacity below 1 or not a whole number, **When** the cache is created, **Then** it throws a RangeError

---

### User Story 2 - Expire entries (Priority: P2)

Responses go stale, so entries can be given a time to live.

**Why this priority**: Only some callers need expiry.

**Independent Test**: Can be fully tested with a fake clock passed as the now option.

**Acceptance Scenarios**:

1. **Given** a cache with ttlMs 1000 where "a" was set at time 0, **When** "a" is read at time 999, **Then** its value is returned
2. **Given** a cache with ttlMs 1000 where "a" was set at time 0, **When** the cache is used at time 1000, **Then** size is 0, has("a") returns false and get("a") returns undefined
3. **Given** a cache with ttlMs 1000 where "a" was set at time 0 and set again at time 500, **When** "a" is read at time 1400, **Then** its value is returned because setting it restarted its time to live
4. **Given** a cache with ttlMs 1000 where "a" was set at time 0 and read with get at time 500, **When** "a" is read at time 1000, **Then** get returns undefined because reading does not extend the time to live

---

### User Story 3 - Inspect the cache (Priority: P3)

A debug page lists what is cached without disturbing it.

**Why this priority**: Only used for debugging.

**Independent Test**: Can be fully tested by calling keys, has and delete.

**Acceptance Scenarios**:

1. **Given** "a", "b" and "c" set in that order and then "a" read with get, **When** keys is called, **Then** it returns "a", "c", "b", most recently used first
2. **Given** a cache with capacity 2 where "a" was set before "b", **When** has("a") is called and then "c" is set, **Then** "a" is evicted because has does not count as a use
3. **Given** a key, **When** delete is called, **Then** it returns true if a live entry was removed and false if there was none or it had expired

---

### Edge Cases

- A cache with capacity 1 keeps only the last key set.
- Setting a key that is already in a full cache never evicts another key.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Only get and set count as a use; has, keys, size and delete never change the order of the other entries or any expiry time
- **FR-002**: An entry expires when the current time is at least the time it was last set plus ttlMs
- **FR-003**: Expired entries MUST never be returned by get, reported by has or keys, or counted in size
- **FR-004**: When set adds a new key to a full cache, expired entries are removed first, and the least recently used live entry is evicted only if the cache is still full
- **FR-005**: Without ttlMs, entries never expire; without now, Date.now is used
- **FR-006**: ttlMs, when given, MUST be a positive number, otherwise the constructor throws a RangeError
- **FR-007**: Keys are compared like Map keys, so object keys match only the same object

## Key Entities

- **LruCache**: A generic class LruCache with type parameters K and V, a capacity and optional ttlMs and now options.
````

### plan.md

````markdown
# Implementation Plan: LRU Cache

## Technical Context

- Language: TypeScript (ES modules), Node 22
- Testing: vitest
- No runtime dependencies

## Public interface

`src/index.ts` exports exactly:

```ts
export interface CacheOptions {
  ttlMs?: number;
  now?: () => number; // milliseconds; defaults to Date.now
}

export class LruCache<K, V> {
  constructor(capacity: number, options?: CacheOptions);
  get(key: K): V | undefined;
  set(key: K, value: V): void;
  has(key: K): boolean;
  delete(key: K): boolean;
  get size(): number;
  keys(): K[]; // most recently used first
}
```

Tests import it with `import { LruCache } from "../src/index.js";`

## Approach

1. Store entries in a Map, whose iteration order is insertion order: the first entry is the least recently used.
2. A use (get or set) deletes the key and inserts it again to move it to the end.
3. Each entry remembers when it was set; check expiry lazily whenever an entry is looked at, and sweep all expired entries before counting or evicting.
````

### Reference tests (hidden from specloop)

- US1-AS1 evicts the least recently set key
- US1-AS2 counts get as a use
- US1-AS3 replaces the value and counts set as a use
- US1-AS4 throws a RangeError for a capacity below 1 or not whole
- US2-AS1 returns an entry before its time to live has passed
- US2-AS2 hides an entry once its time to live has passed
- US2-AS3 restarts the time to live when an entry is set again
- US2-AS4 does not extend the time to live on get
- US3-AS1 lists keys from most to least recently used
- US3-AS2 does not count has as a use
- US3-AS3 reports whether delete removed a live entry
- EC-1 keeps only the last key with capacity 1
- EC-2 never evicts when setting an existing key in a full cache
- FR-001 keys, size and delete do not change the order
- FR-004 removes expired entries before evicting a live one
- FR-005 never expires entries without ttlMs
- FR-006 throws a RangeError for a ttlMs that is not positive
- FR-007 compares object keys by identity

Full code: `evals/cases/07-lru-cache/reference/tests/reference.test.ts`

### Mutants (each must fail the reference tests of the clause it breaks)

- **get-not-a-use** (US1-AS2): get does not move the entry, so eviction is first in, first out
- **ttl-off-by-one** (US2-AS2): An entry expires only after ttlMs has passed, not when it is reached
- **get-extends-ttl** (US2-AS4): get restarts the entry's time to live
- **has-is-a-use** (US3-AS2): has moves the entry to most recently used
- **set-existing-in-place** (US1-AS3): Setting an existing key updates it in place without making it most recently used

---

## 08-split-money

**Tier:** medium. Largest-remainder rounding, tie-breaks, negative totals; cents must add up.

Files: `evals/cases/08-split-money/`

### spec.md

````markdown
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
````

### plan.md

````markdown
# Implementation Plan: Split Money

## Technical Context

- Language: TypeScript (ES modules), Node 22
- Testing: vitest
- No runtime dependencies

## Public interface

`src/index.ts` exports exactly:

```ts
export function splitEvenly(totalCents: number, people: number): number[];
export function allocate(totalCents: number, weights: number[]): number[];
```

Tests import them with `import { splitEvenly, allocate } from "../src/index.js";`

Results are in the same order as the weights.

## Approach

Largest remainder method, in integers:

1. Validate the inputs; handle a negative total by allocating its absolute value and negating.
2. For each weight, share = floor(total × weight / sum of weights) and remainder = (total × weight) mod sum.
3. Hand out the leftover cents one at a time by remainder, largest first, earlier index first on ties.
4. splitEvenly calls allocate with weights of 1.
````

### Reference tests (hidden from specloop)

- US1-AS1 gives the extra cent to the first person
- US1-AS2 splits an even total equally
- US1-AS3 throws a RangeError for fewer than 1 person or a fraction
- US2-AS1 splits exactly by weights
- US2-AS2 hands out leftover cents to make the total
- US2-AS3 gives leftover cents to the largest remainders
- US2-AS4 splits a negative total like a positive one, negated
- US2-AS5 throws a RangeError for invalid weights
- EC-1 gives 0 to every part of a zero total
- EC-2 gives 0 cents to a weight of 0
- FR-001 always adds up to the total in whole cents
- FR-002 breaks ties in favour of the earlier part
- FR-004 matches allocate with weights of 1
- FR-005 throws a RangeError for a total that is not whole

Full code: `evals/cases/08-split-money/reference/tests/reference.test.ts`

### Mutants (each must fail the reference tests of the clause it breaks)

- **leftover-to-first** (US2-AS3): Leftover cents go to the first parts instead of the largest remainders
- **floors-negatives** (US2-AS4): A negative total is split directly, so the extra cents land on the wrong parts
- **drops-leftover** (US2-AS2): Leftover cents are never handed out, so the parts add up to less than the total
- **even-extra-to-last** (US1-AS1): splitEvenly gives the extra cents to the last people
- **allows-zero-weights** (US2-AS5): All-zero weights are accepted and produce NaN

---

## 09-rate-limiter

**Tier:** medium. Token bucket with an injected clock: fractional refill, cap, failed takes, wait time.

Files: `evals/cases/09-rate-limiter/`

### spec.md

````markdown
# Feature Specification: Rate Limiter

**Feature Branch**: `eval-09-rate-limiter`

**Created**: 2026-12-13

**Status**: Ready

**Input**: User description: "Limit how fast each API client can call us, allowing short bursts"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Allow bursts up to a limit (Priority: P1)

An API gateway lets each client make a burst of calls, then refills their allowance at a steady rate.

**Why this priority**: Protects the service from overload.

**Independent Test**: Can be fully tested with a fake clock passed as the now option.

**Acceptance Scenarios**:

1. **Given** a limiter with capacity 3 at time 0, **When** tryTake is called 4 times without time passing, **Then** the first three calls return true and the fourth returns false
2. **Given** a limiter with capacity 3 and refillPerSecond 2 that was emptied at time 0, **When** the clock reaches 500 ms, **Then** 1 token is available and tryTake returns true
3. **Given** a limiter with capacity 3 that has been idle for an hour, **When** available is called, **Then** it returns 3, never more than the capacity
4. **Given** a capacity or refillPerSecond that is not a positive number, **When** the limiter is created, **Then** it throws a RangeError

---

### User Story 2 - Calls with a cost (Priority: P2)

Expensive calls, like bulk exports, cost more than one token.

**Why this priority**: Only some endpoints need it.

**Independent Test**: Can be fully tested by calling tryTake with a cost.

**Acceptance Scenarios**:

1. **Given** a limiter with 5 tokens available, **When** tryTake(3) is called, **Then** it returns true and 2 tokens remain
2. **Given** a limiter with 2 tokens available, **When** tryTake(3) is called, **Then** it returns false and 2 tokens still remain
3. **Given** a cost larger than the capacity, or a cost that is not a positive number, **When** tryTake is called, **Then** it throws a RangeError

---

### User Story 3 - Tell clients when to retry (Priority: P3)

The gateway sends a Retry-After header, so it needs to know how long until a call would be allowed.

**Why this priority**: Helpful to clients but not required.

**Independent Test**: Can be fully tested by calling msUntil.

**Acceptance Scenarios**:

1. **Given** an empty limiter with refillPerSecond 2, **When** msUntil(1) is called, **Then** it returns 500
2. **Given** a limiter with enough tokens, **When** msUntil is called, **Then** it returns 0
3. **Given** 0.5 tokens available and refillPerSecond 3, **When** msUntil(1) is called, **Then** it returns 167, because the exact wait of 166.67 ms is rounded up

---

### Edge Cases

- A failed tryTake does not use up any tokens.
- Costs may be fractions such as 0.5.
- If the clock goes backwards, no tokens are added or removed.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: A new limiter MUST start full
- **FR-002**: Tokens refill continuously at refillPerSecond, so fractions of a token build up: after 250 ms at 2 per second, 0.5 tokens are available
- **FR-003**: available returns the current number of tokens, including fractions
- **FR-004**: msUntil(cost) returns the milliseconds until tryTake(cost) would succeed if nothing else is taken, rounded up to a whole number, and 0 if it would succeed now; it throws a RangeError for the same costs tryTake does
- **FR-005**: The cost defaults to 1
````

### plan.md

````markdown
# Implementation Plan: Rate Limiter

## Technical Context

- Language: TypeScript (ES modules), Node 22
- Testing: vitest
- No runtime dependencies

## Public interface

`src/index.ts` exports exactly:

```ts
export interface LimiterOptions {
  capacity: number;
  refillPerSecond: number;
  now?: () => number; // milliseconds; defaults to Date.now
}

export class RateLimiter {
  constructor(options: LimiterOptions);
  tryTake(cost?: number): boolean;
  available(): number;
  msUntil(cost?: number): number;
}
```

Tests import it with `import { RateLimiter } from "../src/index.js";`

## Approach

A token bucket: store the token count and the time it was last updated. Before every operation, add (elapsed ms / 1000) × refillPerSecond tokens, capped at the capacity, and move the update time forward.
````

### Reference tests (hidden from specloop)

- US1-AS1 allows a burst up to the capacity
- US1-AS2 refills over time
- US1-AS3 never holds more than the capacity
- US1-AS4 throws a RangeError for a capacity or rate that is not positive
- US2-AS1 takes several tokens at once
- US2-AS2 takes nothing when there are not enough tokens
- US2-AS3 throws a RangeError for a cost above capacity or not positive
- US3-AS1 says how long until a token is available
- US3-AS2 returns 0 when there are enough tokens
- US3-AS3 rounds the wait up to whole milliseconds
- EC-1 does not use tokens on a failed take
- EC-2 accepts fractional costs
- EC-3 adds and removes nothing when the clock goes backwards
- FR-001 starts full
- FR-002 refills continuously in fractions of a token
- FR-004 throws a RangeError from msUntil for invalid costs
- FR-005 uses a cost of 1 by default

Full code: `evals/cases/09-rate-limiter/reference/tests/reference.test.ts`

### Mutants (each must fail the reference tests of the clause it breaks)

- **no-cap** (US1-AS3): Tokens keep building up past the capacity
- **failed-take-empties** (US2-AS2): A failed take throws away the remaining tokens
- **starts-empty** (US1-AS1): A new limiter starts with no tokens
- **wait-in-seconds** (US3-AS1): msUntil returns seconds instead of milliseconds
- **refill-per-ms** (US1-AS2): The refill rate is applied per millisecond instead of per second
- **cost-over-capacity** (US2-AS3): A cost larger than the capacity is accepted and simply never succeeds

---

## 10-free-slots

**Tier:** medium. Interval sweep: unsorted, overlapping and contained meetings, clipping, minimum length.

Files: `evals/cases/10-free-slots/`

### spec.md

````markdown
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
````

### plan.md

````markdown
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
````

### Reference tests (hidden from specloop)

- US1-AS1 returns the gaps around a meeting
- US1-AS2 merges overlapping meetings given in any order
- US1-AS3 returns no empty slot between touching meetings
- US1-AS4 leaves out gaps shorter than the minimum
- US1-AS5 counts only the part of a meeting inside working hours
- US2-AS1 throws a RangeError for times not in HH:MM form
- US2-AS2 throws a RangeError when an end is not after its start
- US2-AS3 throws a RangeError for a minimum that is not a whole number of at least 1
- EC-1 returns the whole working hours when there are no meetings
- EC-2 returns nothing when meetings cover the working hours
- EC-3 ignores meetings entirely outside working hours
- FR-001 returns sorted slots inside working hours
- FR-002 handles a meeting inside another
- FR-003 includes gaps exactly as long as the minimum and defaults to 1 minute
- FR-004 writes times with leading zeros
- FR-005 validates meetings outside working hours too

Full code: `evals/cases/10-free-slots/reference/tests/reference.test.ts`

### Mutants (each must fail the reference tests of the clause it breaks)

- **unsorted** (US1-AS2): Meetings are processed in the order given
- **cursor-goes-back** (US1-AS2): The cursor moves to each meeting's end, even when an earlier meeting ends later
- **empty-gaps** (US1-AS3): A meeting that starts exactly when the previous one ends leaves an empty slot
- **strict-minimum** (US1-AS4): A gap exactly as long as the minimum is left out
- **drops-early-meetings** (US1-AS5): Meetings that start before working hours are ignored entirely
- **no-leading-zero** (US1-AS1): Hours are written without a leading zero

---

## 11-expressions

**Tier:** hard. Precedence and associativity (right-assoc ^, unary minus vs ^), exact error positions.

Files: `evals/cases/11-expressions/`

### spec.md

````markdown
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
````

### plan.md

````markdown
# Implementation Plan: Formula Evaluator

## Technical Context

- Language: TypeScript (ES modules), Node 22
- Testing: vitest
- No runtime dependencies

## Public interface

`src/index.ts` exports exactly:

```ts
export class ExpressionError extends Error {
  readonly position: number;
}

export function evaluate(formula: string, variables?: Record<string, number>): number;
```

Tests import them with `import { evaluate, ExpressionError } from "../src/index.js";`

## Approach

1. Tokenize into numbers, names, operators and an end token, each with its start index.
2. Recursive descent, one function per precedence level:
   - sum: product (("+" | "-") product)*
   - product: negation (("*" | "/") negation)*
   - negation: "-" negation | power
   - power: atom ("^" negation)?
   - atom: number | name | "(" sum ")"
3. Compute values while parsing. After the top-level sum, the next token must be the end.
````

### Reference tests (hidden from specloop)

- US1-AS1 multiplies before adding
- US1-AS2 evaluates parentheses first
- US1-AS3 groups subtraction and division from the left
- US1-AS4 groups powers from the right
- US1-AS5 binds a power tighter than a leading minus
- US1-AS6 returns fractions
- US2-AS1 uses supplied names
- US2-AS2 reports an unknown name at its position
- US3-AS1 reports division by zero at the slash
- US3-AS2 reports an unexpected operator at its position
- US3-AS3 reports a formula that ends too early at its length
- US3-AS4 reports an empty formula at position 0
- US3-AS5 reports a character that is not allowed at its position
- EC-1 has no implicit multiplication
- EC-2 allows repeated leading minus
- EC-3 allows a minus at the start of an exponent
- EC-4 rejects an extra closing parenthesis
- EC-5 treats only supplied names as defined
- FR-001 accepts only digits with an optional fractional part
- FR-003 ignores whitespace
- FR-004 has no leading plus

Full code: `evals/cases/11-expressions/reference/tests/reference.test.ts`

### Mutants (each must fail the reference tests of the clause it breaks)

- **power-left** (US1-AS4): Powers group from the left
- **minus-binds-tighter** (US1-AS5): A leading minus is applied to the base before the power
- **subtract-right** (US1-AS3): Addition and subtraction group from the right
- **divide-by-zero-infinity** (US3-AS1): Division by zero returns Infinity instead of throwing
- **position-one-based** (US3-AS2): Unexpected tokens are reported one character too far to the right

---

## 12-cron

**Tier:** hard. Steps/ranges/lists, the day-of-month OR day-of-week rule, leap days, impossible dates.

Files: `evals/cases/12-cron/`

### spec.md

````markdown
# Feature Specification: Cron Schedules

**Feature Branch**: `eval-12-cron`

**Created**: 2026-12-13

**Status**: Ready

**Input**: User description: "Work out when a scheduled job runs next from its cron expression"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Next run of a simple schedule (Priority: P1)

A job scheduler stores each job's cron expression and needs to know when to run it next.

**Why this priority**: Jobs never run without it.

**Independent Test**: Can be fully tested by calling nextRun with fixed dates.

**Acceptance Scenarios**:

1. **Given** the expression "*/15 * * * *" and the time 2026-01-01T10:07:00Z, **When** nextRun is called, **Then** it returns 2026-01-01T10:15:00Z
2. **Given** the expression "0 9 * * *" and the time 2026-01-01T09:00:00Z, **When** nextRun is called, **Then** it returns 2026-01-02T09:00:00Z because the next run is strictly after the given time
3. **Given** the expression "30 8 1 * *" and the time 2026-01-15T00:00:00Z, **When** nextRun is called, **Then** it returns 2026-02-01T08:30:00Z
4. **Given** the expression "* * * * *" and the time 2026-01-01T10:07:30Z, **When** nextRun is called, **Then** it returns 2026-01-01T10:08:00Z

---

### User Story 2 - Calendar rules (Priority: P1)

Schedules for month ends, weekdays and leap days must land on the right calendar day.

**Why this priority**: Wrong days mean missed payroll and reports.

**Independent Test**: Can be fully tested by calling nextRun with expressions that restrict days.

**Acceptance Scenarios**:

1. **Given** the expression "0 0 29 2 *" and the time 2026-03-01T00:00:00Z, **When** nextRun is called, **Then** it returns 2028-02-29T00:00:00Z, the next leap day
2. **Given** the weekday expression "0 12 * * 1-5" and Friday 2026-01-02T12:00:00Z, **When** nextRun is called, **Then** it returns Monday 2026-01-05T12:00:00Z
3. **Given** the expression "0 0 13 * 5", which restricts both the day of the month and the day of the week, and the time 2026-01-01T00:00:00Z, **When** nextRun is called, **Then** it returns Friday 2026-01-02T00:00:00Z, because a day matches when either field matches
4. **Given** the expression "0 0 31 * *" and the time 2026-04-01T00:00:00Z, **When** nextRun is called, **Then** it returns 2026-05-31T00:00:00Z because April has no 31st

---

### User Story 3 - Reject bad schedules (Priority: P2)

Users type cron expressions by hand, so mistakes must be caught when the job is saved.

**Why this priority**: Prevents jobs that silently never run.

**Independent Test**: Can be fully tested by calling nextRun with invalid expressions.

**Acceptance Scenarios**:

1. **Given** an expression with the wrong number of fields, a value out of range, a step of 0 or a backwards range, such as "* * * *", "60 * * * *", "*/0 * * * *" or "5-1 * * * *", **When** nextRun is called, **Then** it throws a SyntaxError
2. **Given** an expression that can never run, such as "0 0 30 2 *" (February 30th), **When** nextRun is called, **Then** it throws a RangeError

---

### Edge Cases

- Fields may be separated by more than one space, and leading and trailing spaces are ignored.
- A list may mix forms: "1,10-12,*/20" in the minute field means minutes 0, 1, 10, 11, 12, 20 and 40.
- Day of the week 7 is out of range; Sunday is only 0.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: An expression has five fields separated by spaces: minute (0-59), hour (0-23), day of the month (1-31), month (1-12) and day of the week (0-6, 0 is Sunday)
- **FR-002**: Each field is "*" or a comma-separated list of items; an item is a number, a range "a-b" with a not greater than b, or "*" or a range followed by "/n" for every n-th value starting at the first value of the range (or the field's minimum for "*")
- **FR-003**: All times are UTC, and the result has zero seconds and milliseconds
- **FR-004**: The result is the earliest matching minute strictly after the given time
- **FR-005**: If the day-of-month and day-of-week fields are both something other than exactly "*", a day matches when either one matches; otherwise a day must match both, where "*" matches every day
- **FR-006**: The given Date MUST NOT be modified
````

### plan.md

````markdown
# Implementation Plan: Cron Schedules

## Technical Context

- Language: TypeScript (ES modules), Node 22
- Testing: vitest
- No runtime dependencies

## Public interface

`src/index.ts` exports exactly:

```ts
export function nextRun(expression: string, after: Date): Date;
```

Tests import it with `import { nextRun } from "../src/index.js";`

## Approach

1. Parse each field into a sorted list of allowed values, throwing SyntaxError on any malformed item.
2. Throw RangeError up front if a restricted day of the month can never occur in any allowed month (only when the day-of-week field is "*").
3. Start one minute after the given time, rounded down to the minute. Walk forward day by day (UTC) through matching days; in each, return the first allowed hour and minute at or after the start time.
````

### Reference tests (hidden from specloop)

- US1-AS1 runs every 15 minutes
- US1-AS2 returns a time strictly after the given time
- US1-AS3 runs on a day of the month
- US1-AS4 rounds a time with seconds up to the next minute
- US2-AS1 finds the next leap day
- US2-AS2 skips weekends
- US2-AS3 matches either day field when both are restricted
- US2-AS4 skips months without the day
- US3-AS1 throws a SyntaxError for malformed expressions
- US3-AS2 throws a RangeError for a schedule that never runs
- EC-1 allows extra spaces between and around fields
- EC-2 accepts lists that mix numbers, ranges and steps
- EC-3 rejects 7 as a day of the week
- FR-002 steps over a range start at the range's first value
- FR-003 returns a UTC time with no seconds
- FR-005 applies only the restricted day field when the other is *
- FR-006 does not modify the given Date

Full code: `evals/cases/12-cron/reference/tests/reference.test.ts`

### Mutants (each must fail the reference tests of the clause it breaks)

- **day-fields-and** (US2-AS3): When both day fields are restricted, a day must match both
- **not-strictly-after** (US1-AS2): The given minute itself can be returned
- **month-zero-based** (US2-AS1): Months are matched as 0-based
- **monday-is-zero** (US2-AS2): Days of the week are counted from Monday
- **seconds-dropped** (US1-AS4): The search starts at the given minute, so a time with seconds can return that same minute

---

## 13-json-patch

**Tier:** hard. RFC 6902 ops, array insert vs replace, pointer escaping order, atomic and non-mutating.

Files: `evals/cases/13-json-patch/`

### spec.md

````markdown
# Feature Specification: JSON Patch

**Feature Branch**: `eval-13-json-patch`

**Created**: 2026-12-13

**Status**: Ready

**Input**: User description: "Apply JSON Patch documents (RFC 6902) to settings, all or nothing"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Change a document (Priority: P1)

A settings service receives small JSON Patch documents from clients and applies them to stored JSON settings.

**Why this priority**: It is how every settings change arrives.

**Independent Test**: Can be fully tested by calling applyPatch on sample documents.

**Acceptance Scenarios**:

1. **Given** the document {"a": 1}, **When** applyPatch adds the value 2 at "/b", **Then** it returns {"a": 1, "b": 2}
2. **Given** a document whose "list" is the array 1, 2, 3, **When** applyPatch adds 9 at "/list/1", **Then** 9 is inserted and the list becomes 1, 9, 2, 3
3. **Given** a document whose "list" is the array 1, 2, 3, **When** applyPatch adds 4 at "/list/-", **Then** 4 is appended and the list becomes 1, 2, 3, 4
4. **Given** the document {"a": 1, "b": 2}, **When** applyPatch removes "/a", **Then** it returns {"b": 2}, and removing "/list/0" from a list 1, 2, 3 leaves 2, 3
5. **Given** the document {"a": 1}, **When** applyPatch replaces "/a" with 5, **Then** it returns {"a": 5}
6. **Given** the document {"a": 1}, **When** applyPatch replaces or removes "/missing", **Then** it throws a PatchError

---

### User Story 2 - Move, copy and test (Priority: P2)

Clients reorganise settings and guard changes with test operations.

**Why this priority**: Less common than add, remove and replace.

**Independent Test**: Can be fully tested by calling applyPatch with move, copy and test operations.

**Acceptance Scenarios**:

1. **Given** the document {"a": 1}, **When** applyPatch moves from "/a" to "/b", **Then** it returns {"b": 1}
2. **Given** the document {"a": {"x": 1}}, **When** applyPatch copies from "/a" to "/c", **Then** "/a" and "/c" hold equal but separate objects, so changing one afterwards does not change the other
3. **Given** a test operation whose value equals the value at its path, even with object keys in a different order, **When** applyPatch is called, **Then** the patch carries on, and if the values differ it throws a PatchError
4. **Given** a move from "/a" to "/a/b", into its own child, **When** applyPatch is called, **Then** it throws a PatchError

---

### User Story 3 - All or nothing (Priority: P1)

A failed patch must never leave settings half changed, and the caller's objects are never touched.

**Why this priority**: Half-applied settings have caused outages.

**Independent Test**: Can be fully tested by applying failing patches and inspecting the input.

**Acceptance Scenarios**:

1. **Given** a patch whose third operation fails, **When** applyPatch is called, **Then** it throws a PatchError whose index is 2, and the document passed in is unchanged
2. **Given** any patch that succeeds, **When** applyPatch is called, **Then** the document passed in is not modified and a new document is returned
3. **Given** keys that contain "/" or "~", **When** paths escape them as "~1" and "~0", **Then** "/a~1b" refers to the key "a/b", "/m~0n" to the key "m~n", and "/~01" to the key "~1"

---

### Edge Cases

- An empty patch returns an equal copy of the document.
- A move to the same path it comes from is allowed and changes nothing.
- On objects, keys that look like numbers are ordinary keys: "/1" on {"1": "x"} refers to the key "1".

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Paths are JSON Pointers: "" is the whole document; otherwise the path starts with "/" and each "/"-separated part is a key, with "~1" decoded to "/" and then "~0" decoded to "~"
- **FR-002**: An array index MUST be digits without a leading zero (except "0" itself) and within the array; add may also use the array's length or "-" to append
- **FR-003**: add on an existing object key replaces its value; add needs the parent of its path to exist
- **FR-004**: remove, replace and test need their path to exist, and move and copy need their from to exist
- **FR-005**: add or replace at "" replaces the whole document; remove at "" is an error
- **FR-006**: test compares by deep equality: objects with the same keys and equal values in any order, arrays with equal items in the same order, other values with ===
- **FR-007**: An unknown op, or a missing path, from or value field, throws a PatchError for that operation
- **FR-008**: The returned document never shares objects or arrays with the document passed in

## Key Entities

- **PatchError**: An Error subclass with a numeric `index`, the 0-based position in the patch of the operation that failed.
````

### plan.md

````markdown
# Implementation Plan: JSON Patch

## Technical Context

- Language: TypeScript (ES modules), Node 22
- Testing: vitest
- No runtime dependencies

## Public interface

`src/index.ts` exports exactly:

```ts
export type Operation =
  | { op: "add"; path: string; value: unknown }
  | { op: "remove"; path: string }
  | { op: "replace"; path: string; value: unknown }
  | { op: "move"; from: string; path: string }
  | { op: "copy"; from: string; path: string }
  | { op: "test"; path: string; value: unknown };

export class PatchError extends Error {
  readonly index: number;
}

export function applyPatch(document: unknown, patch: Operation[]): unknown;
```

Tests import them with `import { applyPatch, PatchError } from "../src/index.js";`

## Approach

1. Deep-copy the document with structuredClone, then apply each operation to the copy in order.
2. Wrap each operation so any failure becomes a PatchError carrying that operation's index. Because only the copy is changed, a failure leaves the input untouched.
3. Helpers: decode a pointer into keys, look up the parent of a path, and resolve array indexes.
4. move = check from is not a prefix of path, read, remove, add. copy = read, deep-copy, add.
````

### Reference tests (hidden from specloop)

- US1-AS1 adds an object key
- US1-AS2 inserts into an array
- US1-AS3 appends with -
- US1-AS4 removes keys and array items
- US1-AS5 replaces a value
- US1-AS6 throws a PatchError when replacing or removing a missing path
- US2-AS1 moves a value
- US2-AS2 copies a value as a separate object
- US2-AS3 tests values by deep equality
- US2-AS4 refuses to move a value into its own child
- US3-AS1 applies all or nothing and reports the failing index
- US3-AS2 never modifies the document passed in
- US3-AS3 decodes ~1 and ~0 in that order
- EC-1 returns an equal copy for an empty patch
- EC-2 allows a move to the same path
- EC-3 treats numeric-looking object keys as keys
- FR-002 rejects leading zeros and out-of-range indexes
- FR-003 replaces an existing key on add and needs the parent
- FR-004 needs the from of copy and move to exist
- FR-005 replaces the whole document at the empty path and refuses to remove it
- FR-007 rejects unknown ops and missing fields
- FR-008 shares no objects with the input

Full code: `evals/cases/13-json-patch/reference/tests/reference.test.ts`

### Mutants (each must fail the reference tests of the clause it breaks)

- **add-overwrites-array-item** (US1-AS2): add at an array index replaces the item instead of inserting
- **mutates-input** (US3-AS2): Operations are applied to the caller's document directly
- **decode-order** (US3-AS3): ~0 is decoded before ~1, so ~01 becomes / instead of ~1
- **test-key-order** (US2-AS3): test compares JSON text, so key order matters
- **index-one-based** (US3-AS1): PatchError's index counts from 1
- **no-dash** (US1-AS3): - is not accepted as the end of an array

---

## 14-build-order

**Tier:** hard. Deterministic topological order, longest-path waves, cycle reporting, missing deps.

Files: `evals/cases/14-build-order/`

### spec.md

````markdown
# Feature Specification: Build Order

**Feature Branch**: `eval-14-build-order`

**Created**: 2026-12-13

**Status**: Ready

**Input**: User description: "Work out the order to build packages in a monorepo from their dependencies, and which can build in parallel"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Build in a valid order (Priority: P1)

A build tool reads which packages depend on which, and builds every package after the packages it depends on.

**Why this priority**: Builds fail without a valid order.

**Independent Test**: Can be fully tested by calling buildOrder on sample dependency maps.

**Acceptance Scenarios**:

1. **Given** app depends on lib and lib depends on util, **When** buildOrder is called, **Then** it returns util, lib, app
2. **Given** tasks b, a and c with no dependencies, listed in that order, **When** buildOrder is called, **Then** it returns a, b, c
3. **Given** app depends on a and b, and a, b and c have no dependencies, **When** buildOrder is called, **Then** it returns a, b, app, c, because whenever several tasks are ready the one that sorts first goes next

---

### User Story 2 - Build in parallel (Priority: P2)

To build faster, the tool groups packages into waves that can each be built in parallel.

**Why this priority**: Speeds up builds but is not required for correctness.

**Independent Test**: Can be fully tested by calling buildWaves on sample dependency maps.

**Acceptance Scenarios**:

1. **Given** app depends on lib, ui and util, lib and ui each depend on util, and util has no dependencies, **When** buildWaves is called, **Then** it returns three waves: util; then lib and ui; then app
2. **Given** tasks with no dependencies, **When** buildWaves is called, **Then** it returns one wave with all of them in sorted order

---

### User Story 3 - Explain broken dependencies (Priority: P1)

When dependencies are broken, the tool says exactly what is wrong instead of building in a bad order.

**Why this priority**: Cycles and typos in dependency names are common and confusing.

**Independent Test**: Can be fully tested by calling buildOrder and buildWaves on broken dependency maps.

**Acceptance Scenarios**:

1. **Given** app depends on ui, ui depends on lib, lib depends on net and net depends on ui, **When** buildOrder or buildWaves is called, **Then** it throws a CycleError whose cycle is lib, net, ui, lib
2. **Given** a depends on itself, **When** buildOrder is called, **Then** it throws a CycleError whose cycle is a, a
3. **Given** a depends on "missing", which is not a task, **When** buildOrder or buildWaves is called, **Then** it throws a MissingDependencyError whose task is "a" and whose dependency is "missing"

---

### Edge Cases

- No tasks gives an empty order and no waves.
- A dependency listed twice counts once.
- A cycle with tasks outside it that depend on it still reports only the cycle: if c depends on a, a on b and b on a, the cycle is a, b, a.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Every task MUST come after all of its dependencies
- **FR-002**: Names are compared as plain strings by UTF-16 code units, so "B" sorts before "a"
- **FR-003**: A task's wave is the first wave after the waves of all its dependencies (a task with no dependencies is in the first wave); tasks within a wave are sorted
- **FR-004**: A CycleError's cycle lists task names so that each one depends on the next, starting and ending with the name in the cycle that sorts first
- **FR-005**: Missing dependencies are checked before cycles; if there are several, the error names the task that sorts first, and its missing dependency that sorts first
- **FR-006**: The input MUST NOT be modified

## Assumptions

- A dependency graph has at most one cycle.

## Key Entities

- **CycleError**: An Error subclass with a `cycle` array of task names.
- **MissingDependencyError**: An Error subclass with `task` and `dependency` string properties.
````

### plan.md

````markdown
# Implementation Plan: Build Order

## Technical Context

- Language: TypeScript (ES modules), Node 22
- Testing: vitest
- No runtime dependencies

## Public interface

`src/index.ts` exports exactly:

```ts
export class CycleError extends Error {
  readonly cycle: string[];
}
export class MissingDependencyError extends Error {
  readonly task: string;
  readonly dependency: string;
}

/** tasks maps each task name to the names of the tasks it depends on. */
export function buildOrder(tasks: Record<string, string[]>): string[];
export function buildWaves(tasks: Record<string, string[]>): string[][];
```

Tests import them with `import { buildOrder, buildWaves, CycleError, MissingDependencyError } from "../src/index.js";`

## Approach

1. Check for missing dependencies, then find a cycle with a depth-first search and rotate it to start at its smallest name.
2. buildOrder: Kahn's algorithm, always taking the smallest ready name (keep the ready list sorted).
3. buildWaves: a task's wave is 0 without dependencies, else 1 + the largest wave among its dependencies; group and sort.
````

### Reference tests (hidden from specloop)

- US1-AS1 builds dependencies first
- US1-AS2 sorts independent tasks
- US1-AS3 always takes the ready task that sorts first
- US2-AS1 groups tasks into waves by depth
- US2-AS2 puts independent tasks in one sorted wave
- US3-AS1 reports a cycle starting at its first name
- US3-AS2 reports a task that depends on itself
- US3-AS3 reports a missing dependency
- EC-1 returns nothing for no tasks
- EC-2 counts a repeated dependency once
- EC-3 reports only the cycle when other tasks depend on it
- FR-001 puts every task after its dependencies
- FR-002 compares names by code units
- FR-003 places a task in the wave after its latest dependency
- FR-005 checks missing dependencies first and reports the first one
- FR-006 does not modify the input

Full code: `evals/cases/14-build-order/reference/tests/reference.test.ts`

### Mutants (each must fail the reference tests of the clause it breaks)

- **input-order** (US1-AS2): Ready tasks are taken in the order they were given, first in, first out
- **fifo-ready** (US1-AS3): Newly ready tasks join the back of the queue instead of being sorted in
- **cycle-not-rotated** (US3-AS1): The cycle starts wherever the search found it
- **shallowest-wave** (US2-AS1): A task goes in the wave after its earliest dependency instead of its latest
- **ignores-missing** (US3-AS3): Dependencies that are not tasks are silently dropped

---

## 15-semver

**Tier:** hard. Prerelease ordering, ^ on 0.x, OR and AND parts, the npm prerelease-matching rule.

Files: `evals/cases/15-semver/`

### spec.md

````markdown
# Feature Specification: Version Ranges

**Feature Branch**: `eval-15-semver`

**Created**: 2026-12-13

**Status**: Ready

**Input**: User description: "Compare semantic versions and check them against npm-style ranges for our plugin registry"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Compare versions (Priority: P1)

A plugin registry sorts plugin releases by semantic version.

**Why this priority**: Everything else builds on comparing versions.

**Independent Test**: Can be fully tested by calling compare on pairs of versions.

**Acceptance Scenarios**:

1. **Given** the versions "1.2.3" and "1.10.0", **When** compare is called, **Then** it returns -1 because the parts compare as numbers
2. **Given** the versions "1.0.0-alpha" and "1.0.0", **When** compare is called, **Then** it returns -1 because a prerelease comes before its release
3. **Given** the prereleases 1.0.0-alpha, 1.0.0-alpha.1, 1.0.0-alpha.beta, 1.0.0-beta, 1.0.0-beta.2, 1.0.0-beta.11 and 1.0.0-rc.1, **When** each is compared with the next, **Then** compare returns -1 every time
4. **Given** the versions "1.0.0+build.1" and "1.0.0+build.2", **When** compare is called, **Then** it returns 0 because build metadata is ignored
5. **Given** an invalid version such as "1.2", "01.2.3", "v1.2.3", "1.2.3-" or "1.2.3-01", **When** compare is called, **Then** it throws a TypeError

---

### User Story 2 - Check a range (Priority: P1)

Plugins declare which host versions they support with npm-style ranges, and the registry checks them.

**Why this priority**: Installing an incompatible plugin breaks the host.

**Independent Test**: Can be fully tested by calling satisfies with versions and ranges.

**Acceptance Scenarios**:

1. **Given** the range "^1.2.3", **When** satisfies is called, **Then** 1.2.3 and 1.9.0 match but 1.2.2 and 2.0.0 do not
2. **Given** the range "^0.2.3", **When** satisfies is called, **Then** 0.2.9 matches but 0.3.0 does not, and for "^0.0.3", 0.0.3 matches but 0.0.4 does not
3. **Given** the range "~1.2.3", **When** satisfies is called, **Then** 1.2.9 matches but 1.3.0 does not
4. **Given** the range ">=1.2.0 <2.0.0", **When** satisfies is called, **Then** 1.5.0 matches and 2.0.0 does not, because comparators separated by spaces must all match
5. **Given** the range "<1.0.0 || >=3.0.0", **When** satisfies is called, **Then** 0.9.0 and 3.1.0 match and 2.0.0 does not, because either side of || may match
6. **Given** the range ">=1.2.0", **When** satisfies is called with the prerelease 1.3.0-beta, **Then** it does not match, but 1.3.0-beta does match ">=1.3.0-alpha", because a prerelease only matches when a comparator in the same part of the range has a prerelease with the same major, minor and patch
7. **Given** an invalid range such as "", ">=", "^1.2", "1.x" or ">=1.0.0 ||", **When** satisfies is called, **Then** it throws a TypeError

---

### User Story 3 - Pick the newest match (Priority: P2)

When installing, the registry picks the newest release that fits the range.

**Why this priority**: Convenience on top of satisfies.

**Independent Test**: Can be fully tested by calling maxSatisfying with lists of versions.

**Acceptance Scenarios**:

1. **Given** the versions 1.2.3, 1.4.0 and 2.0.0 and the range "^1.0.0", **When** maxSatisfying is called, **Then** it returns "1.4.0"
2. **Given** versions none of which match the range, **When** maxSatisfying is called, **Then** it returns null
3. **Given** a list that contains an invalid version, **When** maxSatisfying is called, **Then** it throws a TypeError

---

### Edge Cases

- "=1.2.3" and "1.2.3" both mean exactly that version, ignoring build metadata.
- Extra spaces around comparators and around || are ignored.
- "^1.2.3-beta.2" matches 1.2.3-beta.4 and 1.5.0, but not the prerelease 1.2.4-beta.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: A version is MAJOR.MINOR.PATCH, three numbers without leading zeros, optionally followed by "-" and a prerelease, then optionally "+" and build metadata; the prerelease and build metadata are dot-separated identifiers of 0-9, A-Z, a-z and "-", never empty, and numeric prerelease identifiers have no leading zeros
- **FR-002**: Versions compare by major, then minor, then patch, as numbers; with those equal, a version with a prerelease is lower than one without
- **FR-003**: Prereleases compare identifier by identifier: numeric identifiers as numbers, others in ASCII order, numeric lower than non-numeric, and if all shared identifiers are equal the one with fewer identifiers is lower
- **FR-004**: Build metadata is ignored when comparing and matching
- **FR-005**: A range is one or more parts separated by "||"; a part is one or more comparators separated by spaces; a comparator is an optional operator (=, <, <=, >, >=, ^ or ~) written directly before a full version
- **FR-006**: ^X.Y.Z allows changes that keep the left-most non-zero part: ^1.2.3 means >=1.2.3 <2.0.0, ^0.2.3 means >=0.2.3 <0.3.0, and ^0.0.3 means >=0.0.3 <0.0.4
- **FR-007**: ~X.Y.Z means >=X.Y.Z <X.(Y+1).0
- **FR-008**: compare returns -1, 0 or 1

## Assumptions

- Hyphen ranges ("1.2.3 - 2.0.0"), wildcards ("1.x", "*") and partial versions ("1.2") are not supported and count as invalid.
````

### plan.md

````markdown
# Implementation Plan: Version Ranges

## Technical Context

- Language: TypeScript (ES modules), Node 22
- Testing: vitest
- No runtime dependencies

## Public interface

`src/index.ts` exports exactly:

```ts
export function compare(a: string, b: string): -1 | 0 | 1;
export function satisfies(version: string, range: string): boolean;
export function maxSatisfying(versions: string[], range: string): string | null;
```

Tests import them with `import { compare, satisfies, maxSatisfying } from "../src/index.js";`

## Approach

1. Parse versions with one regular expression into major, minor, patch and a list of prerelease identifiers (numbers or strings).
2. Parse a range into parts, each a list of simple comparators (<, <=, >, >=, =); expand ^ and ~ into a lower and an upper comparator.
3. A version satisfies a part when every comparator holds and, if the version has a prerelease, some comparator in the part has a prerelease on the same major.minor.patch.
````

### Reference tests (hidden from specloop)

- US1-AS1 compares parts as numbers
- US1-AS2 puts a prerelease before its release
- US1-AS3 orders prereleases
- US1-AS4 ignores build metadata
- US1-AS5 throws a TypeError for invalid versions
- US2-AS1 matches caret ranges
- US2-AS2 locks the left-most non-zero part for caret ranges below 1.0.0
- US2-AS3 matches tilde ranges
- US2-AS4 requires all comparators in a part
- US2-AS5 matches either side of ||
- US2-AS6 matches prereleases only against a prerelease on the same version
- US2-AS7 throws a TypeError for invalid ranges
- US3-AS1 picks the newest matching version
- US3-AS2 returns null when nothing matches
- US3-AS3 throws a TypeError for an invalid version in the list
- EC-1 treats = and a bare version as exact
- EC-2 ignores extra spaces
- EC-3 handles caret ranges on prereleases
- FR-003 compares numeric identifiers as lower than alphanumeric ones
- FR-008 returns exactly -1, 0 or 1

Full code: `evals/cases/15-semver/reference/tests/reference.test.ts`

### Mutants (each must fail the reference tests of the clause it breaks)

- **string-compare** (US1-AS1): Major, minor and patch compare as strings, so 10 sorts before 2
- **prerelease-higher** (US1-AS2): A prerelease sorts after its release
- **numeric-after-text** (US1-AS3): Numeric prerelease identifiers sort after alphanumeric ones
- **caret-zero-like-major** (US2-AS2): ^0.y.z allows any 0.x version
- **prereleases-always-match** (US2-AS6): A prerelease matches any range it is inside of
- **or-as-and** (US2-AS5): Every || part must match
