# Implementation Plan: Online Voting System

## Overview

This plan converts the Online Voting System design into incremental coding tasks. The implementation follows a layered approach: database schema first, then backend services, then frontend pages, then integration wiring. Each task builds on the previous and references specific requirements for traceability.

**Stack**: Next.js 14 (App Router) + TypeScript + Tailwind CSS + Framer Motion + ShadCN UI (frontend); Node.js + Express.js + PostgreSQL + Redis + BullMQ (backend); fast-check for property-based tests.

---

## Tasks

- [x] 1. Project structure and shared configuration
  - Initialize the monorepo with `/apps/frontend` (Next.js 14) and `/apps/backend` (Express.js) and `/packages/shared` (shared types/schemas)
  - Install and configure all dependencies: ShadCN UI, Tailwind CSS, Framer Motion, TanStack Query, React Hook Form, Zod, Zustand, fast-check, Vitest, Prisma (or raw `pg`), Redis (`ioredis`), BullMQ
  - Set up ESLint, Prettier, TypeScript strict mode, and path aliases in both apps
  - Create shared Zod schemas for `AadhaarSchema`, `PANSchema`, `VoterIDSchema` in `/packages/shared/schemas.ts`
  - Configure `vitest.config.ts` in backend with `include: ['**/*.pbt.test.ts']` for fast-check suites
  - _Requirements: 6.5, 28.1–28.5_

- [x] 2. Database schema and migrations
  - [x] 2.1 Create PostgreSQL schema migrations for all core tables
    - Write migration files for: `voters`, `voter_verifications`, `otp_sessions`, `elections`, `candidates`, `election_candidates`, `vote_cast_status`, `vote_records`, `audit_logs`, `device_fingerprints`, `admin_users`, `notifications`
    - Add all indexes specified in the design (registration_status, state/district, election status, vote_records, audit_logs, device_fingerprints)
    - Create yearly audit_log partitions (2024–2029) with `PARTITION BY RANGE(created_at)`
    - Grant `INSERT`-only (no `UPDATE`/`DELETE`) on `audit_logs` to the application database user
    - _Requirements: 9.4, 24.1, 24.3, 32.3, 34.4_
  - [x] 2.2 Write property test for vote_records schema — no voter_id column
    - **Property 2: Vote Anonymization — No Voter-Choice Link**
    - Use fast-check to generate arbitrary vote records and assert that `voter_id` column is never present in any `vote_records` row returned from the DB
    - **Validates: Requirements 24.1, 24.3, 24.4**

- [x] 3. Core backend infrastructure and middleware
  - [x] 3.1 Set up Express.js server with middleware stack
    - Configure `helmet` for security headers (HSTS, CSP, X-Frame-Options, X-Content-Type-Options, Referrer-Policy, Permissions-Policy as specified in design)
    - Add `express-rate-limit` backed by Redis for sliding-window rate limiting on all routes
    - Set up request-id middleware (UUID per request) and structured JSON logging (Pino)
    - Configure CORS, body parsers, and error handler with the `ApiError` shape (`error`, `code`, `request_id`, `retry_after`)
    - _Requirements: 6.5, 31.2, 35.4_
  - [x] 3.2 Implement JWT authentication middleware (RS256)
    - Generate RS256 key pair; store private key reference in KMS (stub for local dev using `node:crypto`)
    - Write `generateJWT(payload)` that signs with RS256 and sets `exp = iat + 3600`
    - Write `validateJWT(token)` middleware: verify RS256 signature, check `exp`, check `jti` blacklist in Redis
    - Write `requireRole(role)` middleware that validates JWT `role` claim and logs authorization attempt to audit log
    - _Requirements: 5.1–5.5, 10.3, 11.4_
  - [x] 3.3 Write property test for JWT claims integrity
    - **Property 11: JWT Claims Integrity**
    - Use fast-check to generate arbitrary `{ user_id, role, exp }` payloads, issue JWTs, decode and verify them, and assert `user_id`, `role`, `exp` are byte-for-byte identical to the original
    - **Validates: Requirements 5.1, 5.3, 10.3, 11.4**

- [x] 4. Audit service (append-only logging)
  - [x] 4.1 Implement the Audit Service module
    - Write `auditLog.create({ user_id, user_role, action_type, entity_type, entity_id, before_value, after_value, ip_address, user_agent, device_fingerprint_hash, result, metadata })` that only ever does `INSERT` into `audit_logs`
    - Expose `auditLog.query({ user_id?, action_type?, from?, to?, ip_address?, page, limit })` with filter support
    - Wire `auditLog.create` into the Express error handler so all errors are logged automatically
    - _Requirements: 9.1–9.5, 34.4_
  - [x] 4.2 Write property test for audit log append-only invariant
    - **Property 9: Audit Log Is Append-Only**
    - Use fast-check to generate sequences of audit entries, write them, then attempt `UPDATE` and `DELETE` operations via the application DB user and assert they fail with a permission error
    - **Validates: Requirements 9.4, 34.4**

- [x] 5. Voter registration and multi-level verification (backend)
  - [x] 5.1 Implement voter registration endpoint `POST /api/v1/auth/register`
    - Validate request with Zod: `name`, `email`, `mobile`, `date_of_birth` all required
    - Check email and mobile uniqueness; return descriptive error on duplicate (Requirement 12.3)
    - Encrypt `name` and `dob` with AES-256-GCM via KMS DEK before inserting into `voters.name_encrypted` / `voters.dob_encrypted`
    - Insert `voters` row with `registration_status = 'pending'`; insert empty `voter_verifications` row
    - Enqueue notification job (BullMQ) for confirmation email and SMS
    - Issue short-lived JWT (`verification_token`) for the subsequent verification flow
    - Log action to audit log
    - _Requirements: 6.1, 12.1–12.5_
  - [x] 5.2 Implement Aadhaar OTP verification (`POST /verify/aadhaar/initiate` and `POST /verify/aadhaar/confirm`)
    - `initiate`: validate 12-digit Aadhaar format; call UIDAI stub; hash OTP with bcrypt; insert `otp_sessions` row with `expires_at = NOW() + 300s`; apply rate limit (5 req/300s per voter via Redis)
    - `confirm`: load `otp_sessions` row; check `locked_until`; increment `attempts`; if attempts ≥ 3 set `locked_until = NOW() + 1800s` and return 429; verify bcrypt hash; on success update `voter_verifications.aadhaar_verified = true` and mark session `used = true`
    - Log all attempts to audit log
    - _Requirements: 1.1–1.5_
  - [x] 5.3 Write property test for OTP lockout after threshold
    - **Property 1: OTP Lockout After Threshold**
    - Use fast-check to generate sequences of OTP submissions with 3 or more incorrect attempts and assert every subsequent attempt after the 3rd failure returns a locked status (HTTP 429, `locked_until` set)
    - **Validates: Requirements 1.4**
  - [x] 5.4 Implement PAN verification (`POST /verify/pan`)
    - Validate PAN format `/^[A-Z]{5}[0-9]{4}[A-Z]{1}$/`; call NSDL PAN API stub
    - Guard: require `aadhaar_verified = true` for the voter before proceeding (sequential enforcement)
    - On success: update `voter_verifications.pan_verified = true`, set `pan_hash = SHA-256(pan)`
    - On failure: return error with `retry_after: 60`
    - _Requirements: 2.1–2.4, 13.2_
  - [x] 5.5 Write property test for sequential verification ordering
    - **Property 6: Verification Steps Are Strictly Sequential**
    - Use fast-check to generate arbitrary verification step orderings and assert that step N always returns an error unless step N-1 is completed; verify the 4-step sequence is the only valid path
    - **Validates: Requirements 13.1, 13.2, 13.3, 13.4**
  - [x] 5.6 Implement face eKYC verification (`POST /verify/face`)
    - Guard: require `pan_verified = true`
    - Accept `multipart/form-data` with `frame` (base64) and `liveness_token`
    - Call AWS Rekognition stub: liveness check → if failed, log and reject (Requirement 3.6)
    - Call CompareFaces stub; extract `confidence` score
    - If `confidence >= 85`: set `face_verified = true`; return `next_step: voter_id`
    - If `confidence < 85`: decrement remaining attempts (max 3); after 3 failures return rejection
    - _Requirements: 3.1–3.6, 13.3_
  - [x] 5.7 Write property test for face verification confidence threshold
    - **Property 12: Face Verification Confidence Threshold**
    - Use fast-check to generate arbitrary confidence scores (floats 0–100) and assert verification succeeds if and only if `confidence >= 85`, with no exceptions
    - **Validates: Requirements 3.4, 3.5**
  - [x] 5.8 Implement Voter ID validation (`POST /verify/voter-id`)
    - Guard: require `face_verified = true`
    - Validate Voter ID format `/^[A-Z]{3}[0-9]{7}$/`; call ECI Voter Roll API stub
    - Extract and store `state`, `district`, `constituency`, `municipality`, `village`, `ward` into `voters` table
    - Set `voter_id_verified = true`, `voter_id_hash = SHA-256(voter_id_number)`
    - When all 4 verifications complete: set `voters.registration_status = 'approved'`
    - Enqueue approval notification (BullMQ)
    - _Requirements: 4.1–4.5, 13.4, 13.5_

- [x] 6. Checkpoint — Verify registration and verification flow
  - Ensure all tests pass, ask the user if questions arise.

- [x] 7. Election management (backend)
  - [x] 7.1 Implement election CRUD endpoints
    - `POST /api/v1/elections`: validate required fields (`name`, `category`, `start_time`, `end_time`, `Location_Criteria`); enforce `end_time > start_time`; validate category-specific location fields (State requires `state` + `district`; Local requires `municipality`, `village`, `ward`, `constituency`); insert with `status = 'draft'`; log to audit
    - `PUT /api/v1/elections/:id`: enforce `status = 'draft'` guard; allow editing; log before/after values to audit
    - `GET /api/v1/elections/:id`: return election detail
    - _Requirements: 14.1–14.5, 18.1–18.5_
  - [x] 7.2 Implement election lifecycle endpoints (publish, suspend)
    - `POST /elections/:id/publish`: guard `status = 'draft'`; set `status = 'published'`; log to audit
    - `POST /elections/:id/suspend`: guard `status IN ('published', 'active')`; require `reason` in body; set `status = 'suspended'`; log reason to audit (Requirement 19.5)
    - Reject invalid transitions and return 409 with machine-readable `code`
    - _Requirements: 19.1–19.5_
  - [x] 7.3 Write property test for election status transition monotonicity
    - **Property 5: Election Status Transitions Are Monotonic**
    - Use fast-check to generate arbitrary sequences of status-transition commands and assert only valid forward transitions are accepted (`draft→published→active→ended`, `published/active→suspended`); backwards or invalid transitions always return an error
    - **Validates: Requirements 18.3, 18.4, 18.5, 19.1, 19.3, 20.1, 20.3**
  - [x] 7.4 Implement election lifecycle BullMQ scheduler job
    - Create repeating BullMQ job (`check-elections`) running every 60 seconds
    - Job activates `published` elections whose `start_time <= NOW()` (set `status = 'active'`)
    - Job ends `active` elections whose `end_time <= NOW()` (set `status = 'ended'`)
    - Log each status change to audit log
    - _Requirements: 20.1–20.5_
  - [x] 7.5 Implement candidate management endpoints
    - `POST /candidates`: require `name`, `party_affiliation`, `symbol`; insert candidate
    - `POST /elections/:id/candidates`: validate election exists and `status = 'draft'`; insert `election_candidates` row with unique `id`; log to audit
    - `PUT /candidates/:id`: guard — no votes may exist in associated elections
    - `DELETE /elections/:id/candidates/:cid`: guard — prevent removal if any `vote_records` rows exist for `election_candidate_id`
    - _Requirements: 21.1–21.5_

- [x] 8. Location-based eligibility and voter-scoped elections (backend)
  - [x] 8.1 Implement voter-scoped elections list `GET /api/v1/elections`
    - Fetch `voters` row for the JWT `sub` to get location fields
    - Execute the eligibility SQL query from the design (National OR State-match OR Local-match) against `elections` with `status IN ('published', 'active')`
    - Attach `has_voted` boolean from `vote_cast_status` for each election
    - Return paginated list
    - _Requirements: 15.1–15.5_
  - [x] 8.2 Write property test for location eligibility correctness
    - **Property 4: Location Eligibility Is Correct for All Categories**
    - Use fast-check to generate arbitrary `VoterLocation` and `ElectionCriteria` objects and assert `isVoterEligibleForElection` returns `true` iff: category is National, OR state+district match for State, OR all five local fields match for Local
    - **Validates: Requirements 15.3, 15.4, 15.5**

- [x] 9. Vote casting service (backend)
  - [x] 9.1 Implement vote eligibility check `GET /api/v1/votes/eligibility/:electionId`
    - Check all 5 conditions conjunctively: `registration_status = 'approved'`, all 4 verifications complete, election `status = 'active'`, `vote_cast_status.has_voted = false`, location eligibility
    - Return which specific condition fails if any (Requirement 16.5)
    - _Requirements: 16.1–16.5_
  - [x] 9.2 Write property test for conjunctive eligibility check
    - **Property 8: Voting Eligibility Check Is Conjunctive**
    - Use fast-check to generate voter/election state with one or more failing conditions and assert the vote is always denied if ANY single condition fails; all conditions must be true simultaneously for the vote to proceed
    - **Validates: Requirements 16.1, 16.2, 16.3, 16.4, 16.5**
  - [x] 9.3 Implement `POST /api/v1/votes/cast` with atomic transaction
    - Re-run all eligibility checks inside the transaction (defense in depth)
    - Generate `vote_token = HMAC-SHA256(election_secret_from_KMS, random_nonce)` — discard nonce
    - Encrypt vote: `encrypted_vote = AES-256-GCM({ election_candidate_id, timestamp }, election_DEK)`
    - Execute atomic `BEGIN` transaction: `INSERT vote_records`, `UPDATE election_candidates.vote_count += 1`, `UPDATE vote_cast_status SET has_voted = true`; `COMMIT`
    - Update/insert `device_fingerprints` row; if `vote_count > 3` set `flagged = true`, enqueue admin alert job
    - Log vote event to audit log (no voter-choice link: log `election_id`, `receipt_id`, `ip_address`, `device_fingerprint_hash`)
    - Return `{ receipt_id, timestamp }`
    - Handle concurrent race: unique constraint on `(voter_id, election_id)` in `vote_cast_status` returns 409 on duplicate
    - _Requirements: 7.1–7.5, 8.2, 8.5, 9.2, 23.4, 23.5, 24.2–24.4_
  - [x] 9.4 Write property test for one vote per voter per election
    - **Property 3: One Vote Per Voter Per Election**
    - Use fast-check to generate concurrent or sequential vote-cast sequences for the same voter/election pair and assert only the first succeeds; all subsequent attempts return a rejection regardless of order or timing
    - **Validates: Requirements 7.1, 7.2, 7.3, 16.4**
  - [x] 9.5 Write property test for vote count invariant
    - **Property 7: Vote Count Invariant**
    - Use fast-check to generate arbitrary numbers of votes cast for an election and assert `SUM(election_candidates.vote_count) = COUNT(vote_records WHERE election_id = X)` holds after every transaction
    - **Validates: Requirements 26.2, 26.3**
  - [x] 9.6 Write property test for device fingerprint flag threshold
    - **Property 10: Device Fingerprint Flag Threshold**
    - Use fast-check to generate sequences of votes with repeated device fingerprint hashes and assert that once a fingerprint's vote count in one election exceeds 3, the fingerprint is flagged and an admin alert is emitted, regardless of submission order
    - **Validates: Requirements 8.3, 8.4**

- [x] 10. Checkpoint — Verify voting flow and security invariants
  - Ensure all tests pass, ask the user if questions arise.

- [x] 11. Results service (backend)
  - [x] 11.1 Implement live statistics endpoint `GET /api/v1/elections/:id/live-stats`
    - Serve from Redis cache (`live_stats:{electionId}`); on cache miss query PostgreSQL replica
    - Create BullMQ repeating job (every 300s) that aggregates `vote_count` per candidate and writes to Redis (TTL 360s)
    - Return `total_votes`, `turnout_percentage`, per-candidate vote counts (admin only)
    - Block voter-role access to live counts while election is active (Requirement 25.5)
    - _Requirements: 25.1–25.5, 32.4_
  - [x] 11.2 Implement results publishing `POST /api/v1/results/:electionId/publish`
    - Guard: election `status = 'ended'`
    - Calculate final vote counts per candidate; determine winner (highest `vote_count`)
    - Update `elections.result_status = 'published'`, `winning_candidate_id`
    - Log to audit log
    - _Requirements: 26.1–26.5_
  - [x] 11.3 Implement published results endpoint `GET /api/v1/results/:electionId`
    - Return results only if `result_status = 'published'`; accessible to both Admin and Voter roles
    - Include winner object, per-candidate `vote_count` and `percentage`
    - _Requirements: 26.4, 26.5_
  - [x] 11.4 Implement analytics endpoint `GET /api/v1/results/:electionId/analytics`
    - Vote distribution by candidate (percentages)
    - Voter turnout by location (group by state/district/constituency from `voters` joined via `vote_cast_status`)
    - Voting timeline (votes per hour from `vote_records.timestamp`)
    - All aggregations from encrypted data without decrypting individual votes (use `vote_count` on `election_candidates`, not raw `vote_records`)
    - _Requirements: 27.1–27.5_
  - [x] 11.5 Implement PDF analytics export `GET /api/v1/results/:electionId/analytics/export`
    - Generate PDF report using `pdfkit` or `puppeteer` containing all analytics data
    - Store in S3/blob storage; return pre-signed download URL
    - _Requirements: 27.4_

- [x] 12. Admin dashboard, voter management, and audit endpoints (backend)
  - [x] 12.1 Implement admin dashboard stats `GET /api/v1/admin/dashboard/stats`
    - Return: `total_voters`, `active_elections`, `votes_last_24h`, `pending_registrations`, `system_uptime_pct`, `avg_response_ms`
    - Cache stats in Redis with 60s TTL (Requirement 17.5)
    - _Requirements: 17.1–17.5_
  - [x] 12.2 Implement voter management endpoints (admin)
    - `GET /admin/voters`: paginated list with `registration_status` filter; default to `pending`
    - `GET /admin/voters/:id`: voter detail + all 4 verification levels + completion status
    - `POST /admin/voters/:id/approve`: set `registration_status = 'approved'`; enqueue email+SMS notification
    - `POST /admin/voters/:id/reject`: require `reason`; set `registration_status = 'rejected'`; enqueue notification
    - Log all status changes (before/after) to audit log
    - _Requirements: 22.1–22.5_
  - [x] 12.3 Implement audit log query endpoint `GET /api/v1/admin/audit-logs`
    - Support filtering by `user_id`, `action_type`, `from` (ISO timestamp), `to`, `ip_address`
    - Paginate with `page` and `limit`
    - _Requirements: 9.5_
  - [x] 12.4 Implement security flags endpoint `GET /api/v1/admin/security/flags`
    - Return all `device_fingerprints` rows where `flagged = true`, joined with election name
    - _Requirements: 8.3, 8.4_

- [x] 13. Notification service (backend)
  - [x] 13.1 Implement BullMQ notification worker
    - Create `notifications` queue worker that processes `email` and `sms` jobs
    - Email: integrate SES/SendGrid stub; SMS: integrate Twilio/SNS stub
    - On dispatch success: update `notifications.status = 'sent'`, `sent_at`
    - On failure: update `notifications.error`; retry with exponential backoff (3 attempts)
    - _Requirements: 12.5, 22.5_

- [x] 14. Next.js frontend — global layout and authentication context
  - [x] 14.1 Set up Next.js App Router global layout and theme
    - Create `<RootLayout>` with `<ThemeProvider>`, `<AuthProvider>`, `<ToastProvider>`
    - Configure Tailwind CSS with custom colors: Deep Blue `#1E3A8A` (primary), Indigo `#4F46E5` (secondary), Emerald Green `#10B981` (success)
    - Set up `<PageTransition>` component using Framer Motion `AnimatePresence` + `motion.div` (200–400ms transition per Requirement 29.1)
    - Implement `<Navbar>` with role-gated navigation links
    - Ensure WCAG 2.1 AA contrast ratios for all text/background color pairs
    - _Requirements: 29.1, 30.1–30.5_
  - [x] 14.2 Implement `<AuthProvider>` and auth utilities
    - Store JWT in `localStorage` (encrypted); expose `useAuth()` hook with `user`, `role`, `logout`
    - Implement `logout`: call `POST /auth/logout` API, clear localStorage, redirect to login
    - Implement route guard HOC/component that redirects unauthenticated users
    - Configure TanStack Query `QueryClient` with default `staleTime: 300_000` (Requirement 32.4)
    - _Requirements: 5.3–5.5, 10.4, 11.3, 11.5_

- [x] 15. Frontend — voter registration and verification pages
  - [x] 15.1 Build voter registration page (`/register`)
    - Form with `name`, `email`, `mobile`, `date_of_birth` fields using React Hook Form + Zod
    - Inline validation errors within 200ms (Requirement 31.1)
    - Loading spinner on submit (Requirement 29.3); success toast for 3000ms (Requirement 31.3)
    - On success: redirect to `/verify/aadhaar`
    - _Requirements: 12.1–12.5, 31.1–31.4_
  - [x] 15.2 Build `<VerificationStepper>` shared component and layout
    - 4-step progress indicator showing Aadhaar → PAN → Face → Voter ID
    - Current step highlighted; completed steps checked; future steps disabled
    - Wrap all `/verify/*` pages in `(auth)/layout.tsx` with this stepper
    - _Requirements: 13.1–13.5_
  - [x] 15.3 Build Aadhaar OTP verification page (`/verify/aadhaar`)
    - Input for 12-digit Aadhaar; on submit call `POST /verify/aadhaar/initiate`
    - Show OTP input after initiation; countdown timer (300s); submit calls `POST /verify/aadhaar/confirm`
    - Display lockout message with remaining time on 429 response (Requirement 1.4)
    - Animated success/failure feedback (Requirement 29.4)
    - _Requirements: 1.1–1.5_
  - [x] 15.4 Build PAN verification page (`/verify/pan`)
    - PAN input with format hint; submit calls `POST /verify/pan`
    - Show retry-after timer on failure (60s); animated feedback
    - _Requirements: 2.1–2.4_
  - [x] 15.5 Build face eKYC verification page (`/verify/face`)
    - Request camera permission (`navigator.mediaDevices.getUserMedia`)
    - Capture frame on button click; display liveness guidance; submit to `POST /verify/face`
    - Show confidence score on failure; display attempts remaining (max 3)
    - _Requirements: 3.1–3.6_
  - [x] 15.6 Build Voter ID validation page (`/verify/voter-id`)
    - Voter ID input; submit calls `POST /verify/voter-id`
    - On success: show "Verification Complete" animated banner; redirect to `/voter/elections`
    - _Requirements: 4.1–4.5, 13.5_

- [x] 16. Frontend — voter-facing elections and voting flow
  - [x] 16.1 Build eligible elections list page (`/voter/elections`)
    - Fetch `GET /elections` with TanStack Query; display `<ElectionCard>` components
    - `<ElectionCard>` shows: election name, category, status badge, start/end times, candidate count, "Already Voted" badge if `has_voted = true`
    - Responsive grid layout (mobile 1-col, tablet 2-col, desktop 3-col)
    - _Requirements: 15.1–15.5, 28.1–28.3_
  - [x] 16.2 Build election detail and voting flow pages
    - `/voter/elections/[electionId]`: call `GET /votes/eligibility/:id` on load; display eligibility status or proceed to vote
    - `/voter/elections/[electionId]/vote`: display `<CandidateCard>` grid; on candidate select show `<VoteConfirmDialog>` with Framer Motion animation
    - Confirmation dialog shows selected candidate details; "Confirm Vote" button calls `POST /votes/cast`
    - On success: show receipt_id in success screen with animated checkmark; navigate to `/voter/elections`
    - On 409 (already voted): show error toast; redirect
    - _Requirements: 16.1–16.5, 23.1–23.5, 29.2–29.4_
  - [x] 16.3 Build published results page (`/voter/elections/[electionId]/results`)
    - Fetch `GET /results/:electionId`; only show if `result_status = 'published'`
    - Render `<ResultsChart>` (animated bar chart, 1000ms animation per Requirement 29.5) with vote counts/percentages per candidate
    - Highlight winner
    - _Requirements: 26.4, 26.5, 29.5_

- [x] 17. Frontend — admin pages
  - [x] 17.1 Build admin dashboard page (`/admin/dashboard`)
    - Fetch `GET /admin/dashboard/stats` with `refetchInterval: 60_000` (Requirement 17.5)
    - Display stat cards: total voters, active elections, votes last 24h, pending registrations, uptime %, avg response ms
    - Responsive card grid layout
    - _Requirements: 17.1–17.5_
  - [x] 17.2 Build election management pages (`/admin/elections/*`)
    - List page: table of all elections with status badges; "New Election", "Publish", "Suspend" action buttons
    - Create page (`/admin/elections/new`): form with `name`, `category` select, `start_time`, `end_time` datetime pickers, dynamic location fields based on category selection; calls `POST /elections`
    - Edit page (`/admin/elections/[id]/edit`): pre-populated form; `start_time`/`end_time`/`Location_Criteria` fields disabled if status ≠ draft
    - Publish/Suspend: confirmation modals before calling respective endpoints
    - _Requirements: 14.1–14.5, 18.1–18.5, 19.1–19.5_
  - [x] 17.3 Build candidate management page (`/admin/elections/[id]/candidates`)
    - List assigned candidates with vote counts
    - "Add Candidate" modal: name, party affiliation, symbol (image upload); calls `POST /elections/:id/candidates`
    - Disable "Remove" button if votes exist for that candidate
    - _Requirements: 21.1–21.5_
  - [x] 17.4 Build live election stats page (`/admin/elections/[id]/live`)
    - Fetch `GET /elections/:id/live-stats` with `refetchInterval: 30_000`
    - Display live vote counts per candidate; total votes; turnout percentage
    - _Requirements: 25.1–25.4_
  - [x] 17.5 Build voter management pages (`/admin/voters/*`)
    - List page: tabbed view (All, Pending, Approved, Rejected); paginated table with search
    - Detail page (`/admin/voters/[id]`): voter info, 4 verification checkboxes (read-only), "Approve" / "Reject with reason" action buttons
    - _Requirements: 22.1–22.5_
  - [x] 17.6 Build results management and analytics page (`/admin/results/[electionId]`)
    - Show final results with `<ResultsChart>` (same component as voter view)
    - Analytics section: vote distribution pie chart, turnout by location table, voting timeline chart
    - "Export PDF" button calling `GET /results/:electionId/analytics/export`; show download link
    - _Requirements: 26.1–27.5_
  - [x] 17.7 Build audit log viewer page (`/admin/audit`)
    - `<AuditLogTable>` with filter controls: user_id, action_type, date range, IP address
    - Paginated results with sortable columns
    - _Requirements: 9.5_
  - [x] 17.8 Build security flags page (`/admin/security`)
    - Fetch `GET /admin/security/flags`; display `<DeviceFlagBadge>` entries with fingerprint hash, election, vote count, flagged_at
    - _Requirements: 8.3, 8.4_

- [x] 18. Frontend — responsive design and accessibility
  - [x] 18.1 Implement responsive layouts for all pages
    - Verify mobile (<768px), tablet (768–1024px), desktop (>1024px) breakpoints across all pages
    - Ensure layout adjusts within 200ms on orientation change (use CSS transitions, no JS delay)
    - Verify all interactive elements have `min-width: 44px; min-height: 44px` touch targets on mobile
    - Run `axe-core` accessibility scan; fix all WCAG 2.1 AA violations
    - _Requirements: 28.1–28.5, 30.4_

- [x] 19. Checkpoint — Verify full frontend and backend integration
  - Ensure all tests pass, ask the user if questions arise.

- [x] 20. Voter profile, data export, and compliance features
  - [x] 20.1 Implement voter profile page and data export
    - `GET /voter/profile` endpoint: decrypt and return voter personal data
    - `POST /voter/data-export` endpoint: assemble all voter data (voters, voter_verifications, vote_cast_status); enqueue export job; return within 48h (Requirement 34.2)
    - `POST /voter/delete-request` endpoint: anonymize `name_encrypted`, `dob_encrypted`, `email`, `mobile` fields; retain `vote_cast_status` rows for election integrity (Requirement 34.3)
    - Build `/voter/profile` page with "Download My Data" and "Delete My Data" buttons
    - _Requirements: 34.1–34.3_

- [x] 21. Background jobs and system monitoring
  - [x] 21.1 Implement system monitoring and alert jobs
    - BullMQ job (every 60s): check auth failure rate in audit logs; if rate > 20% in last 300s, enqueue security alert notification (Requirement 35.3)
    - BullMQ job (every 300s): check avg API response time from APM metrics; if > 1000ms, alert (Requirement 35.4)
    - BullMQ job (every 300s): check disk/DB metrics; alert on > 85% disk (Requirement 35.5), DB connection failures (Requirement 35.2)
    - Expose uptime metric for `GET /admin/dashboard/stats`
    - _Requirements: 35.1–35.5_
  - [x] 21.2 Implement database backup job
    - BullMQ cron job (every 86400s): trigger PostgreSQL `pg_dump` to S3/blob storage (encrypted)
    - After backup: verify integrity by running a test restore to a shadow schema; on failure send alert
    - Set S3 lifecycle policy for 90-day retention (Requirement 33.3)
    - _Requirements: 33.1–33.5_

- [x] 22. End-to-end wiring, integration tests, and performance verification
  - [x] 22.1 Wire all frontend API calls to backend and verify end-to-end flows
    - Confirm all TanStack Query hooks point to correct API paths
    - Verify JWT is sent as `Authorization: Bearer <token>` on all authenticated calls
    - Confirm Redis caching is working for elections, live stats, and dashboard stats
    - Verify BullMQ queues (notifications, scheduler, live stats) are all connected to Redis
    - _Requirements: 32.3, 32.4_
  - [x] 22.2 Write integration tests for the complete voting flow
    - Test the full flow against a test PostgreSQL database: register → verify (all 4 steps) → list elections → cast vote → receive receipt → view published results
    - Mock all external APIs (UIDAI, NSDL PAN, AWS Rekognition, ECI)
    - Test rejection paths: duplicate registration, wrong OTP lockout, second vote attempt, ineligible voter
    - _Requirements: 7.3, 9.2, 12.3, 16.5, 23.5_
  - [x] 22.3 Write k6 performance test script
    - Script: 10,000 concurrent virtual users, 2-minute ramp-up
    - Thresholds: `p95(http_req_duration) < 2000` for page loads, `p99(http_req_duration) < 500` for vote submissions
    - _Requirements: 32.1, 32.2_

- [x] 23. Final checkpoint — Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

---

## Notes

- Tasks marked with `*` are optional and can be skipped for aGO ON faster MVP
- All 12 correctness properties from the design are covered by property-based test sub-tasks (Properties 1–12)
- Each task references specific requirements for full traceability
- External API integrations (UIDAI, NSDL, AWS Rekognition, ECI) should be stubbed during development and replaced with real credentials in production configuration
- KMS integration can use a local `node:crypto` AES-256-GCM stub in development (env-gated)
- The `vote_records` table intentionally has no `voter_id` column — this is enforced at schema level, not application level
- Checkpoints at Tasks 6, 10, 19, and 23 provide incremental validation milestones

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["2.1", "3.1"] },
    { "id": 1, "tasks": ["2.2", "3.2", "4.1"] },
    { "id": 2, "tasks": ["3.3", "4.2", "5.1"] },
    { "id": 3, "tasks": ["5.2", "7.1"] },
    { "id": 4, "tasks": ["5.3", "5.4", "7.2", "7.4"] },
    { "id": 5, "tasks": ["5.5", "5.6", "7.3", "7.5", "8.1"] },
    { "id": 6, "tasks": ["5.7", "5.8", "8.2", "9.1", "13.1"] },
    { "id": 7, "tasks": ["9.2", "9.3", "11.1", "12.1", "12.3", "12.4"] },
    { "id": 8, "tasks": ["9.4", "9.5", "9.6", "11.2", "11.3", "12.2", "14.1"] },
    { "id": 9, "tasks": ["11.4", "14.2", "21.1", "21.2"] },
    { "id": 10, "tasks": ["11.5", "15.1", "15.2"] },
    { "id": 11, "tasks": ["15.3", "15.4", "15.5", "17.1"] },
    { "id": 12, "tasks": ["15.6", "17.2", "17.5"] },
    { "id": 13, "tasks": ["16.1", "17.3", "17.4", "17.7", "17.8"] },
    { "id": 14, "tasks": ["16.2", "17.6", "18.1"] },
    { "id": 15, "tasks": ["16.3", "20.1"] },
    { "id": 16, "tasks": ["22.1"] },
    { "id": 17, "tasks": ["22.2", "22.3"] }
  ]
}
```
