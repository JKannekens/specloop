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
