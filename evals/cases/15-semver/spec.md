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
