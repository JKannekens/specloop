# Tasks: URL Shortener

## Phase 1: Setup (Shared Infrastructure)

- [x] T001 Create project structure per implementation plan
- [ ] T002 [P] Configure linting in eslint.config.js

## Phase 3: User Story 1 - Shorten a URL (Priority: P1)

- [ ] T003 [P] [US1] Create Link model in src/models/link.ts
- [ ] T004 [US1] Implement shorten service in src/services/shorten.ts (depends on T003)
- [ ] T005 [US1] Add POST /links and GET /:code routes in src/routes/links.ts (depends on T004)

## Phase 4: User Story 2 - Track clicks (Priority: P2)

- [ ] T006 [P] [US2] Create Click model in src/models/click.ts
- [ ] T007 [US2] Record clicks on redirect in src/routes/links.ts (depends on T005, T006)
