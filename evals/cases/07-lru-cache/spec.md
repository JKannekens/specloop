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
