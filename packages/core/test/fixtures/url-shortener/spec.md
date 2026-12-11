# Feature Specification: URL Shortener

**Feature Branch**: `001-url-shortener`

**Created**: 2026-12-11

**Status**: Draft

**Input**: User description: "Let users shorten long URLs and track clicks"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Shorten a URL (Priority: P1)

A visitor pastes a long URL and gets a short link they can share.

**Why this priority**: Without shortening there is no product.

**Independent Test**: Can be fully tested by submitting a URL and following the returned short link.

**Acceptance Scenarios**:

1. **Given** a valid URL, **When** the user submits it, **Then** the system returns a short code of 7 characters
2. **Given** a short code exists, **When** someone visits `/{code}`, **Then** they are redirected with HTTP 301 to the original URL
3. **Given** an invalid URL, **When** the user submits it, **Then** the system responds with HTTP 400 and an error message

---

### User Story 2 - Track clicks (Priority: P2)

The link owner can see how many times their short link was followed.

**Why this priority**: Analytics is the main reason people choose us over competitors.

**Independent Test**: Can be tested by visiting a short link N times and checking the count.

**Acceptance Scenarios**:

1. **Given** a short link visited 3 times, **When** the owner requests its stats, **Then** the click count is 3

---

### Edge Cases

- What happens when the same URL is submitted twice?
- How does the system handle a code collision?

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: System MUST generate unique 7-character base62 codes
- **FR-002**: System MUST reject URLs that are not http or https
- **FR-003**: System MUST expire links after [NEEDS CLARIFICATION: expiry period not specified - never, 30 days, configurable?]

### Key Entities

- **Link**: A short code mapped to an original URL, with a creation date
- **Click**: One visit to a link, with a timestamp

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Redirects complete in under 50 ms at p95
- **SC-002**: The system handles 1000 redirects per second

## Assumptions

- Users do not need accounts for v1
