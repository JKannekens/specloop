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
