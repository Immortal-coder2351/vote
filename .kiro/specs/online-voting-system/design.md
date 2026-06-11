# Design Document: Online Voting System

## Overview

The Online Voting System is a government-grade web application built to support National, State, and Local elections for Indian citizens. It enforces multi-level identity verification (Aadhaar OTP → PAN → Face eKYC → Voter ID), cryptographic vote anonymization, and fraud prevention, while providing a responsive, accessible UI with real-time results for administrators.

The system is designed to handle 10,000 concurrent users, process votes in under 500 ms, and remain compliant with India's Personal Data Protection Act and Election Commission regulations.

### Key Design Goals

- **Security-first**: AES-256 encryption at rest, TLS 1.3 in transit, append-only audit logs, role-enforced access
- **Vote anonymization**: No direct database link between voter identity and vote choice
- **Fraud prevention**: One-vote enforcement, device fingerprinting, anomaly detection
- **Scalability**: Redis caching, BullMQ async queues, PostgreSQL read replicas, horizontal scaling
- **Compliance**: PDPA compliance, 5-year audit retention, WCAG 2.1 AA accessibility

---

## Architecture

### High-Level Component Diagram

```mermaid
graph TB
    subgraph Client ["Client Layer (Browser / Mobile)"]
        UI[Next.js 14 App Router<br/>React + TypeScript + Tailwind + Framer Motion]
    end

    subgraph CDN ["CDN / Edge"]
        CF[CloudFront / Azure CDN<br/>Static Assets + Edge Cache]
    end

    subgraph API ["API Layer"]
        GW[API Gateway<br/>Rate Limiting + WAF]
        AUTH[Auth Service<br/>JWT + OAuth 2.0]
        VOTE[Vote Service<br/>Cast + Verify]
        ELECTION[Election Service<br/>CRUD + Lifecycle]
        USER[User Service<br/>Registration + Verification]
        RESULT[Results Service<br/>Aggregate + Publish]
        AUDIT[Audit Service<br/>Append-only Logging]
        NOTIF[Notification Service<br/>Email + SMS]
    end

    subgraph Queue ["Async Queue"]
        BULL[BullMQ / Redis<br/>Background Jobs]
    end

    subgraph DB ["Data Layer"]
        PG_PRIMARY[(PostgreSQL Primary<br/>Read/Write)]
        PG_REPLICA[(PostgreSQL Replica<br/>Read-only)]
        REDIS[(Redis<br/>Cache + Sessions + Queues)]
        S3[S3 / Blob Storage<br/>Encrypted Backups + PDFs]
    end

    subgraph External ["External Services"]
        AADHAAR[UIDAI Aadhaar API<br/>OTP + Verification]
        PAN_API[NSDL PAN API<br/>PAN Verification]
        FACE[AWS Rekognition /<br/>Azure Face API<br/>Liveness + Match]
        VOTER_ROLL[ECI Voter Roll API<br/>Voter ID Validation]
        SMS[SMS Gateway<br/>Twilio / SNS]
        EMAIL[Email Service<br/>SES / SendGrid]
        KMS[AWS KMS / Azure Key Vault<br/>Encryption Keys]
    end

    subgraph Monitor ["Observability"]
        LOG[CloudWatch / Azure Monitor]
        APM[Application Performance Monitor]
        ALERT[PagerDuty / SNS Alerts]
    end

    UI --> CF
    CF --> GW
    GW --> AUTH
    GW --> VOTE
    GW --> ELECTION
    GW --> USER
    GW --> RESULT
    AUTH --> REDIS
    VOTE --> BULL
    VOTE --> PG_PRIMARY
    VOTE --> KMS
    ELECTION --> PG_PRIMARY
    ELECTION --> REDIS
    USER --> PG_PRIMARY
    USER --> AADHAAR
    USER --> PAN_API
    USER --> FACE
    USER --> VOTER_ROLL
    RESULT --> PG_REPLICA
    AUDIT --> PG_PRIMARY
    BULL --> NOTIF
    BULL --> RESULT
    NOTIF --> SMS
    NOTIF --> EMAIL
    PG_PRIMARY --> PG_REPLICA
    BULL --> REDIS
    API --> LOG
    API --> APM
    APM --> ALERT
    PG_PRIMARY --> S3
```

### Deployment Architecture

```mermaid
graph LR
    subgraph AZ1 ["Availability Zone 1"]
        API1[API Servers x3]
        WORKER1[BullMQ Workers x2]
    end
    subgraph AZ2 ["Availability Zone 2"]
        API2[API Servers x3]
        WORKER2[BullMQ Workers x2]
    end
    LB[Application Load Balancer] --> API1
    LB[Application Load Balancer] --> API2
    API1 --> PG_P[(PG Primary - AZ1)]
    API2 --> PG_P
    PG_P -- streaming replication --> PG_R[(PG Replica - AZ2)]
    API1 --> RC[(Redis Cluster<br/>3 node)]
    API2 --> RC
    WORKER1 --> RC
    WORKER2 --> RC
```

All services run in Docker containers orchestrated by ECS Fargate (AWS) or Azure Container Apps, enabling auto-scaling based on CPU and request load.

---

## Components and Interfaces

### Service Boundaries

| Service | Responsibility | Key Dependencies |
|---|---|---|
| **Auth Service** | JWT issuance/validation, session management, OAuth | Redis, KMS, PostgreSQL |
| **User Service** | Voter registration, multi-level verification orchestration | Aadhaar API, PAN API, Face API, Voter Roll API |
| **Election Service** | Election CRUD, lifecycle management, scheduling | PostgreSQL, Redis, BullMQ |
| **Vote Service** | Vote casting, eligibility check, encryption, receipt | PostgreSQL, KMS, Redis, BullMQ |
| **Results Service** | Aggregation, publishing, analytics, PDF export | PostgreSQL Replica, S3 |
| **Audit Service** | Append-only event logging, filtering | PostgreSQL (audit schema) |
| **Notification Service** | Email + SMS dispatch | SES/SendGrid, Twilio/SNS |

### Frontend Page Structure

```
app/
├── (public)/
│   ├── page.tsx                  # Landing page
│   ├── login/page.tsx            # Login entry point
│   └── register/page.tsx         # New voter registration
├── (auth)/
│   ├── verify/
│   │   ├── aadhaar/page.tsx      # Step 1: Aadhaar OTP
│   │   ├── pan/page.tsx          # Step 2: PAN verification
│   │   ├── face/page.tsx         # Step 3: Face eKYC
│   │   └── voter-id/page.tsx     # Step 4: Voter ID
│   └── layout.tsx                # Verification stepper layout
├── voter/
│   ├── elections/
│   │   ├── page.tsx              # Eligible elections list
│   │   └── [electionId]/
│   │       ├── page.tsx          # Election detail
│   │       ├── vote/page.tsx     # Voting flow
│   │       └── results/page.tsx  # Published results
│   └── profile/page.tsx          # Voter profile + data export
└── admin/
    ├── dashboard/page.tsx         # Stats overview
    ├── elections/
    │   ├── page.tsx               # Election list
    │   ├── new/page.tsx           # Create election
    │   └── [id]/
    │       ├── edit/page.tsx      # Edit election
    │       ├── candidates/page.tsx
    │       └── live/page.tsx      # Live stats
    ├── voters/
    │   ├── page.tsx               # Voter management
    │   └── [id]/page.tsx          # Voter detail + approval
    ├── results/
    │   └── [electionId]/page.tsx  # Results management
    ├── analytics/page.tsx         # Analytics + PDF export
    ├── audit/page.tsx             # Audit log viewer
    └── security/page.tsx          # Device flags + alerts
```

### Component Hierarchy

```
<RootLayout>
  <ThemeProvider>
    <AuthProvider>            # JWT context, role-gated routing
      <ToastProvider>         # Global notifications
        <Navbar />
        <PageTransition>      # Framer Motion layout animation
          {children}
        </PageTransition>
      </ToastProvider>
    </AuthProvider>
  </ThemeProvider>
</RootLayout>
```

Key shared components:
- `<VerificationStepper>` — 4-step progress indicator
- `<ElectionCard>` — Election preview with status badge
- `<CandidateCard>` — Candidate with party symbol
- `<VoteConfirmDialog>` — Animated confirmation modal
- `<ResultsChart>` — Animated bar/pie chart (Recharts + Framer Motion)
- `<AuditLogTable>` — Filterable audit entries
- `<DeviceFlagBadge>` — Security alert indicator

### State Management

- **Server State**: TanStack Query (React Query) for all API data — caching, background refetch, optimistic updates
- **Auth State**: React Context + `localStorage` (encrypted JWT token)
- **Form State**: React Hook Form + Zod schema validation
- **UI State**: Zustand for global UI (sidebar, modal, loading)
- **Real-time**: Polling via `useQuery` with `refetchInterval` for live statistics; WebSocket upgrade path available via Socket.io

---

## Data Models

### Entity-Relationship Overview

```mermaid
erDiagram
    VOTER ||--o{ VOTER_VERIFICATION : has
    VOTER ||--o{ VOTE_CAST_STATUS : has
    VOTER ||--o{ AUDIT_LOG : generates
    ELECTION ||--o{ ELECTION_CANDIDATE : has
    ELECTION ||--o{ VOTE_CAST_STATUS : tracks
    ELECTION ||--o{ VOTE_RECORD : contains
    CANDIDATE ||--o{ ELECTION_CANDIDATE : assigned_to
    VOTE_RECORD ||--|| ELECTION_CANDIDATE : for
    ADMIN ||--o{ AUDIT_LOG : generates
```

### Database Schema (PostgreSQL)

#### Table: `voters`

```sql
CREATE TABLE voters (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email           VARCHAR(255) UNIQUE NOT NULL,
    mobile          VARCHAR(15)  UNIQUE NOT NULL,
    name_encrypted  BYTEA NOT NULL,           -- AES-256 encrypted
    dob_encrypted   BYTEA NOT NULL,           -- AES-256 encrypted
    registration_status VARCHAR(20) NOT NULL  -- pending|approved|rejected
                    DEFAULT 'pending'
                    CHECK (registration_status IN ('pending','approved','rejected')),
    state           VARCHAR(100),
    district        VARCHAR(100),
    constituency    VARCHAR(100),
    municipality    VARCHAR(100),
    village         VARCHAR(100),
    ward            VARCHAR(50),
    rejection_reason TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_voters_registration_status ON voters(registration_status);
CREATE INDEX idx_voters_state_district ON voters(state, district);
```

#### Table: `voter_verifications`

```sql
CREATE TABLE voter_verifications (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    voter_id        UUID NOT NULL REFERENCES voters(id) ON DELETE CASCADE,
    aadhaar_verified    BOOLEAN NOT NULL DEFAULT false,
    aadhaar_verified_at TIMESTAMPTZ,
    pan_verified        BOOLEAN NOT NULL DEFAULT false,
    pan_verified_at     TIMESTAMPTZ,
    face_verified       BOOLEAN NOT NULL DEFAULT false,
    face_verified_at    TIMESTAMPTZ,
    voter_id_verified   BOOLEAN NOT NULL DEFAULT false,
    voter_id_verified_at TIMESTAMPTZ,
    aadhaar_hash    VARCHAR(64),   -- SHA-256 hash, never plaintext
    pan_hash        VARCHAR(64),
    voter_id_hash   VARCHAR(64),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (voter_id)
);
```

#### Table: `otp_sessions`

```sql
CREATE TABLE otp_sessions (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    voter_id        UUID NOT NULL REFERENCES voters(id),
    otp_hash        VARCHAR(64) NOT NULL,     -- bcrypt hash
    purpose         VARCHAR(30) NOT NULL,      -- aadhaar_verify
    attempts        INTEGER NOT NULL DEFAULT 0,
    locked_until    TIMESTAMPTZ,
    expires_at      TIMESTAMPTZ NOT NULL,      -- +300 seconds
    used            BOOLEAN NOT NULL DEFAULT false,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_otp_sessions_voter_id ON otp_sessions(voter_id);
```

#### Table: `elections`

```sql
CREATE TABLE elections (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name            VARCHAR(255) NOT NULL,
    description     TEXT,
    category        VARCHAR(20) NOT NULL
                    CHECK (category IN ('National','State','Local')),
    status          VARCHAR(20) NOT NULL DEFAULT 'draft'
                    CHECK (status IN ('draft','published','active','ended','suspended')),
    start_time      TIMESTAMPTZ NOT NULL,
    end_time        TIMESTAMPTZ NOT NULL,
    -- Location criteria
    state           VARCHAR(100),
    district        VARCHAR(100),
    municipality    VARCHAR(100),
    village         VARCHAR(100),
    ward            VARCHAR(50),
    constituency    VARCHAR(100),
    -- Results
    result_status   VARCHAR(20) DEFAULT 'pending'
                    CHECK (result_status IN ('pending','processing','published')),
    winning_candidate_id UUID,
    total_votes     INTEGER NOT NULL DEFAULT 0,
    created_by      UUID NOT NULL,             -- admin user id
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_end_after_start CHECK (end_time > start_time)
);

CREATE INDEX idx_elections_status ON elections(status);
CREATE INDEX idx_elections_category ON elections(category);
CREATE INDEX idx_elections_start_time ON elections(start_time);
CREATE INDEX idx_elections_end_time ON elections(end_time);
```

#### Table: `candidates`

```sql
CREATE TABLE candidates (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name                VARCHAR(255) NOT NULL,
    party_affiliation   VARCHAR(255) NOT NULL,
    symbol              VARCHAR(255) NOT NULL,   -- image URL or symbol code
    bio                 TEXT,
    photo_url           VARCHAR(512),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

#### Table: `election_candidates`

```sql
CREATE TABLE election_candidates (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    election_id     UUID NOT NULL REFERENCES elections(id),
    candidate_id    UUID NOT NULL REFERENCES candidates(id),
    vote_count      INTEGER NOT NULL DEFAULT 0,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (election_id, candidate_id)
);

CREATE INDEX idx_ec_election_id ON election_candidates(election_id);
```

#### Table: `vote_cast_status`

```sql
-- Tracks ONLY whether a voter has voted — no vote choice stored here
CREATE TABLE vote_cast_status (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    voter_id        UUID NOT NULL REFERENCES voters(id),
    election_id     UUID NOT NULL REFERENCES elections(id),
    has_voted       BOOLEAN NOT NULL DEFAULT false,
    voted_at        TIMESTAMPTZ,
    ip_address      INET,
    device_fingerprint_hash VARCHAR(64),
    receipt_id      UUID,                        -- given to voter as proof
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (voter_id, election_id)
);

CREATE INDEX idx_vcs_voter_election ON vote_cast_status(voter_id, election_id);
CREATE INDEX idx_vcs_election_id ON vote_cast_status(election_id);
```

#### Table: `vote_records`

```sql
-- Anonymized — no voter_id column
CREATE TABLE vote_records (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    election_id             UUID NOT NULL REFERENCES elections(id),
    election_candidate_id   UUID NOT NULL REFERENCES election_candidates(id),
    vote_token              VARCHAR(64) NOT NULL UNIQUE,  -- HMAC-SHA256 token
    encrypted_vote          BYTEA NOT NULL,               -- AES-256 encrypted
    encryption_key_id       VARCHAR(128) NOT NULL,        -- KMS key reference
    timestamp               TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- No voter_id index intentional — prevents correlation
CREATE INDEX idx_vote_records_election ON vote_records(election_id);
CREATE INDEX idx_vote_records_ec ON vote_records(election_candidate_id);
```

#### Table: `audit_logs`

```sql
-- Append-only: no UPDATE or DELETE granted to application user
CREATE TABLE audit_logs (
    id              BIGSERIAL PRIMARY KEY,
    user_id         UUID,                        -- nullable for system events
    user_role       VARCHAR(20),
    action_type     VARCHAR(100) NOT NULL,
    entity_type     VARCHAR(50),
    entity_id       UUID,
    before_value    JSONB,
    after_value     JSONB,
    ip_address      INET,
    user_agent      TEXT,
    device_fingerprint_hash VARCHAR(64),
    result          VARCHAR(20) NOT NULL,        -- success|failure|blocked
    metadata        JSONB,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
) PARTITION BY RANGE (created_at);

-- Yearly partitions for 5-year retention
CREATE TABLE audit_logs_2024 PARTITION OF audit_logs
    FOR VALUES FROM ('2024-01-01') TO ('2025-01-01');
CREATE TABLE audit_logs_2025 PARTITION OF audit_logs
    FOR VALUES FROM ('2025-01-01') TO ('2026-01-01');
-- ...etc through 2029

CREATE INDEX idx_audit_user_id ON audit_logs(user_id);
CREATE INDEX idx_audit_action_type ON audit_logs(action_type);
CREATE INDEX idx_audit_created_at ON audit_logs(created_at);
CREATE INDEX idx_audit_ip ON audit_logs(ip_address);
```

#### Table: `device_fingerprints`

```sql
CREATE TABLE device_fingerprints (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    fingerprint_hash VARCHAR(64) NOT NULL,
    election_id     UUID NOT NULL REFERENCES elections(id),
    vote_count      INTEGER NOT NULL DEFAULT 0,
    flagged         BOOLEAN NOT NULL DEFAULT false,
    flagged_at      TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (fingerprint_hash, election_id)
);

CREATE INDEX idx_df_hash_election ON device_fingerprints(fingerprint_hash, election_id);
CREATE INDEX idx_df_flagged ON device_fingerprints(flagged) WHERE flagged = true;
```

#### Table: `admin_users`

```sql
CREATE TABLE admin_users (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email           VARCHAR(255) UNIQUE NOT NULL,
    password_hash   VARCHAR(255) NOT NULL,       -- bcrypt
    name            VARCHAR(255) NOT NULL,
    is_active       BOOLEAN NOT NULL DEFAULT true,
    last_login_at   TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

#### Table: `notifications`

```sql
CREATE TABLE notifications (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    recipient_id    UUID NOT NULL,
    recipient_type  VARCHAR(20) NOT NULL,        -- voter|admin
    channel         VARCHAR(10) NOT NULL,        -- email|sms
    subject         VARCHAR(255),
    body            TEXT NOT NULL,
    status          VARCHAR(20) NOT NULL DEFAULT 'pending',
    sent_at         TIMESTAMPTZ,
    error           TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_notif_recipient ON notifications(recipient_id, status);
```

---

## API Design

All API routes are prefixed with `/api/v1`. Authentication is via `Authorization: Bearer <JWT>` header except public routes.

### Authentication & Verification

| Method | Path | Auth | Description |
|---|---|---|---|
| `POST` | `/auth/register` | None | Register new voter |
| `POST` | `/auth/login` | None | Admin login |
| `POST` | `/auth/logout` | JWT | Invalidate session |
| `POST` | `/auth/refresh` | JWT | Refresh access token |
| `POST` | `/verify/aadhaar/initiate` | JWT(voter) | Send Aadhaar OTP |
| `POST` | `/verify/aadhaar/confirm` | JWT(voter) | Submit OTP |
| `POST` | `/verify/pan` | JWT(voter) | Verify PAN |
| `POST` | `/verify/face` | JWT(voter) | Upload frame for face check |
| `POST` | `/verify/voter-id` | JWT(voter) | Validate Voter ID |
| `GET`  | `/verify/status` | JWT(voter) | Get verification level status |

#### `POST /auth/register`

```json
// Request
{
  "name": "Arjun Sharma",
  "email": "arjun@example.com",
  "mobile": "9876543210",
  "date_of_birth": "1990-05-15"
}

// Response 201
{
  "voter_id": "uuid",
  "message": "Registration successful. Please complete identity verification.",
  "verification_token": "jwt-short-lived"
}
```

#### `POST /verify/aadhaar/initiate`

```json
// Request
{ "aadhaar_number": "123456789012" }

// Response 200
{ "message": "OTP sent to registered mobile", "otp_session_id": "uuid", "expires_in": 300 }
```

#### `POST /verify/aadhaar/confirm`

```json
// Request
{ "otp_session_id": "uuid", "otp": "123456" }

// Response 200
{ "verified": true, "next_step": "pan" }

// Response 429 (locked)
{ "error": "Too many attempts. Locked for 1800 seconds.", "retry_after": 1800 }
```

#### `POST /verify/face`

```json
// Request (multipart/form-data)
{ "frame": "<base64 image>", "liveness_token": "token-from-sdk" }

// Response 200
{ "verified": true, "confidence": 92.4, "next_step": "voter_id" }

// Response 422
{ "verified": false, "confidence": 71.2, "attempts_remaining": 2 }
```

### Elections

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/elections` | JWT(voter) | List eligible elections for voter |
| `GET` | `/elections/:id` | JWT | Get election detail |
| `POST` | `/elections` | JWT(admin) | Create election |
| `PUT` | `/elections/:id` | JWT(admin) | Edit election (draft only) |
| `POST` | `/elections/:id/publish` | JWT(admin) | Publish election |
| `POST` | `/elections/:id/suspend` | JWT(admin) | Suspend election |
| `GET` | `/elections/:id/candidates` | JWT | List candidates |
| `GET` | `/elections/:id/live-stats` | JWT(admin) | Live vote counts |

#### `GET /elections` (voter-scoped)

```json
// Response 200
{
  "elections": [
    {
      "id": "uuid",
      "name": "General Election 2024",
      "category": "National",
      "status": "active",
      "start_time": "2024-04-01T08:00:00Z",
      "end_time": "2024-04-01T18:00:00Z",
      "candidate_count": 5,
      "has_voted": false
    }
  ],
  "total": 1
}
```

#### `POST /elections`

```json
// Request
{
  "name": "Maharashtra Assembly Election 2024",
  "description": "...",
  "category": "State",
  "start_time": "2024-11-20T07:00:00Z",
  "end_time": "2024-11-20T18:00:00Z",
  "state": "Maharashtra",
  "district": "Pune"
}

// Response 201
{ "id": "uuid", "status": "draft" }
```

### Voting

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/votes/eligibility/:electionId` | JWT(voter) | Check eligibility |
| `POST` | `/votes/cast` | JWT(voter) | Cast a vote |
| `GET` | `/votes/receipt/:receiptId` | JWT(voter) | Get vote receipt |

#### `POST /votes/cast`

```json
// Request
{
  "election_id": "uuid",
  "election_candidate_id": "uuid",
  "device_fingerprint": "fp-hash-string",
  "confirmation_token": "token-from-confirmation-screen"
}

// Response 200
{
  "success": true,
  "receipt_id": "uuid",
  "message": "Your vote has been cast successfully.",
  "timestamp": "2024-04-01T10:34:22Z"
}

// Response 409 (already voted)
{ "error": "You have already cast your vote in this election." }

// Response 403 (ineligible)
{ "error": "You are not eligible to vote in this election.", "reason": "location_mismatch" }
```

### Candidates

| Method | Path | Auth | Description |
|---|---|---|---|
| `POST` | `/candidates` | JWT(admin) | Create candidate |
| `PUT` | `/candidates/:id` | JWT(admin) | Edit candidate |
| `POST` | `/elections/:id/candidates` | JWT(admin) | Assign candidate to election |
| `DELETE` | `/elections/:id/candidates/:cid` | JWT(admin) | Remove candidate (if no votes) |

### Voter Management (Admin)

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/admin/voters` | JWT(admin) | List voters (paginated, filterable) |
| `GET` | `/admin/voters/:id` | JWT(admin) | Voter detail + verification status |
| `POST` | `/admin/voters/:id/approve` | JWT(admin) | Approve registration |
| `POST` | `/admin/voters/:id/reject` | JWT(admin) | Reject registration with reason |

### Results

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/results/:electionId` | JWT | Get results (published) |
| `POST` | `/results/:electionId/publish` | JWT(admin) | Publish final results |
| `GET` | `/results/:electionId/analytics` | JWT(admin) | Analytics data |
| `GET` | `/results/:electionId/analytics/export` | JWT(admin) | Download PDF report |

#### `GET /results/:electionId`

```json
// Response 200
{
  "election_id": "uuid",
  "election_name": "General Election 2024",
  "result_status": "published",
  "total_votes": 1842901,
  "winner": {
    "candidate_id": "uuid",
    "name": "Priya Verma",
    "party_affiliation": "National Progressive Party",
    "vote_count": 923450,
    "percentage": 50.13
  },
  "candidates": [
    {
      "candidate_id": "uuid",
      "name": "Priya Verma",
      "party_affiliation": "National Progressive Party",
      "vote_count": 923450,
      "percentage": 50.13
    }
  ]
}
```

### Admin Dashboard & Audit

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/admin/dashboard/stats` | JWT(admin) | Dashboard statistics |
| `GET` | `/admin/audit-logs` | JWT(admin) | Query audit logs |
| `GET` | `/admin/security/flags` | JWT(admin) | Flagged device fingerprints |

#### `GET /admin/dashboard/stats`

```json
{
  "total_voters": 1250000,
  "active_elections": 3,
  "votes_last_24h": 45231,
  "pending_registrations": 184,
  "system_uptime_pct": 99.97,
  "avg_response_ms": 145,
  "generated_at": "2024-04-01T10:00:00Z"
}
```

### Voter Profile

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/voter/profile` | JWT(voter) | Get own profile |
| `POST` | `/voter/data-export` | JWT(voter) | Request personal data export |
| `POST` | `/voter/delete-request` | JWT(voter) | Request data anonymization |

---

## Authentication Flow

### Multi-Level Verification Sequence

```mermaid
sequenceDiagram
    participant B as Browser
    participant API as API Gateway
    participant US as User Service
    participant EXT as External APIs
    participant DB as PostgreSQL
    participant R as Redis
    participant KMS as KMS

    Note over B,KMS: Phase 1 — Registration
    B->>API: POST /auth/register
    API->>US: createVoter(name, email, mobile, dob)
    US->>DB: INSERT voters (status=pending)
    US-->>B: 201 { voter_id, verification_token }

    Note over B,KMS: Phase 2 — Aadhaar OTP (Step 1)
    B->>API: POST /verify/aadhaar/initiate {aadhaar}
    API->>US: validateAadhaarFormat()
    US->>EXT: UIDAI: generate OTP
    EXT-->>US: OTP dispatched
    US->>DB: INSERT otp_sessions (hash, expires_at)
    US-->>B: 200 { otp_session_id, expires_in: 300 }

    B->>API: POST /verify/aadhaar/confirm {otp}
    API->>US: verifyOTP()
    US->>DB: SELECT otp_sessions, check attempts
    alt OTP valid
        US->>DB: UPDATE voter_verifications.aadhaar_verified=true
        US-->>B: 200 { verified: true, next_step: pan }
    else 3 failed attempts
        US->>DB: UPDATE otp_sessions.locked_until=+1800s
        US-->>B: 429 locked
    end

    Note over B,KMS: Phase 3 — PAN (Step 2)
    B->>API: POST /verify/pan {pan}
    US->>EXT: NSDL PAN verification API
    EXT-->>US: verified/failed
    US->>DB: UPDATE voter_verifications.pan_verified=true
    US-->>B: 200 { next_step: face }

    Note over B,KMS: Phase 4 — Face eKYC (Step 3)
    B->>API: POST /verify/face {frame, liveness_token}
    US->>EXT: AWS Rekognition: liveness check
    EXT-->>US: liveness result
    US->>EXT: AWS Rekognition: CompareFaces (vs Aadhaar photo)
    EXT-->>US: confidence score
    alt confidence >= 85%
        US->>DB: UPDATE voter_verifications.face_verified=true
        US-->>B: 200 { next_step: voter_id }
    else
        US-->>B: 422 { attempts_remaining }
    end

    Note over B,KMS: Phase 5 — Voter ID (Step 4)
    B->>API: POST /verify/voter-id {voter_id_number}
    US->>EXT: ECI Voter Roll API
    EXT-->>US: voter data + location
    US->>DB: UPDATE voters (state, district, constituency...)
    US->>DB: UPDATE voter_verifications.voter_id_verified=true
    US->>DB: UPDATE voters.registration_status='approved'
    US-->>B: 200 { verified: true }

    Note over B,KMS: Phase 6 — JWT Issuance
    B->>API: POST /auth/token
    API->>KMS: sign JWT with RS256 key
    KMS-->>API: signed JWT
    API->>R: store session metadata (jti → ttl 3600s)
    API-->>B: 200 { access_token, expires_in: 3600 }
```

### JWT Structure

```json
// Header
{ "alg": "RS256", "typ": "JWT", "kid": "key-2024-04" }

// Payload
{
  "sub": "voter-uuid",
  "jti": "unique-token-id",
  "role": "voter",
  "iat": 1712000000,
  "exp": 1712003600,
  "verification_complete": true
}
```

JWT validation on every request:
1. Verify RS256 signature against public key from KMS
2. Check `exp` claim not expired
3. Check `jti` against Redis blacklist (for logouts)
4. Validate `role` matches route requirements

---

## Security Architecture

### Encryption Strategy

```
Data at Rest:
  Personal data (name, dob, aadhaar hash) → AES-256-GCM via KMS DEK
  Vote records (encrypted_vote)           → AES-256-GCM, unique DEK per election
  KMS: AWS KMS / Azure Key Vault manages DEK rotation

Data in Transit:
  All HTTP traffic                        → TLS 1.3 (ECDHE + AES-256-GCM)
  Database connections                    → TLS mutual auth
  Internal service mesh                  → mTLS (service-to-service)

Keys:
  JWT signing                            → RS256 asymmetric, 2048-bit, rotated quarterly
  Data encryption                        → AES-256 DEK, wrapped by KMS CMK
  Vote encryption                        → Per-election unique DEK generated at election creation
```

### Vote Anonymization Design

The critical design principle: **the voter's choice must be cryptographically unlinkable to their identity**.

```
Step 1 — Eligibility check (reads vote_cast_status table)
         voter_id + election_id → has_voted = false ✓

Step 2 — Generate vote_token
         vote_token = HMAC-SHA256(
           key  = election_secret (stored in KMS),
           data = vote_submission_nonce (random UUID, discarded after use)
         )
         The nonce is never persisted → token cannot be reversed to voter

Step 3 — Encrypt vote choice
         encrypted_vote = AES-256-GCM(
           plaintext = { election_candidate_id, timestamp },
           key       = election_DEK from KMS
         )

Step 4 — Atomic transaction
         BEGIN;
           INSERT INTO vote_records
             (election_id, election_candidate_id, vote_token, encrypted_vote, ...);
           UPDATE election_candidates SET vote_count = vote_count + 1
             WHERE id = election_candidate_id;
           UPDATE vote_cast_status SET has_voted = true, voted_at = NOW()
             WHERE voter_id = X AND election_id = Y;
         COMMIT;

Step 5 — Return receipt_id (UUID from vote_cast_status row)
         The receipt proves participation but does NOT encode the vote choice
```

The `vote_records` table has **no `voter_id` column**. The `vote_cast_status` table has **no `vote_choice` column**. These two tables share no foreign key, making correlation impossible at the database layer.

### Fraud Prevention Architecture

```mermaid
flowchart TD
    A[Vote Request] --> B{JWT Valid?}
    B -- No --> DENY[403 Unauthorized]
    B -- Yes --> C{Registration approved?}
    C -- No --> DENY
    C -- Yes --> D{All 4 verifications complete?}
    D -- No --> DENY
    D -- Yes --> E{Election Active?}
    E -- No --> DENY
    E -- Yes --> F{Vote_Cast_Status = false?}
    F -- Already voted --> DENY
    F -- false --> G{Location eligible?}
    G -- No --> DENY
    G -- Yes --> H[Generate device fingerprint hash]
    H --> I{Fingerprint vote_count > 3?}
    I -- Yes --> FLAG[Flag + Alert Admin]
    FLAG --> J[Still allow vote but flag]
    I -- No --> J
    J --> K[Atomic vote transaction]
    K --> L[Audit log entry]
    L --> RECEIPT[Return receipt_id]
```

### Rate Limiting

| Endpoint | Limit | Window |
|---|---|---|
| `POST /verify/aadhaar/initiate` | 5 req | 300s per voter |
| `POST /verify/aadhaar/confirm` | 3 attempts | per OTP session |
| `POST /votes/cast` | 1 req | per voter per election (DB-enforced) |
| `POST /auth/register` | 10 req | 3600s per IP |
| All admin endpoints | 100 req | 60s per admin |

Rate limiting is enforced at the API Gateway layer using Redis counters with sliding window.

### Input Validation

All inputs validated with Zod schemas on both client (React Hook Form) and server:

```typescript
const AadhaarSchema = z.string().regex(/^\d{12}$/, "Must be 12 digits");
const PANSchema = z.string().regex(/^[A-Z]{5}[0-9]{4}[A-Z]{1}$/, "Invalid PAN format");
const VoterIDSchema = z.string().regex(/^[A-Z]{3}[0-9]{7}$/, "Invalid Voter ID format");
```

### Security Headers

All responses include:
```
Strict-Transport-Security: max-age=31536000; includeSubDomains; preload
Content-Security-Policy: default-src 'self'; script-src 'self' 'nonce-{random}'
X-Frame-Options: DENY
X-Content-Type-Options: nosniff
Referrer-Policy: strict-origin-when-cross-origin
Permissions-Policy: camera=(self), microphone=()
```

---

## Location-Based Eligibility Algorithm

```typescript
interface VoterLocation {
  state?: string;
  district?: string;
  constituency?: string;
  municipality?: string;
  village?: string;
  ward?: string;
}

interface ElectionCriteria {
  category: 'National' | 'State' | 'Local';
  state?: string;
  district?: string;
  municipality?: string;
  village?: string;
  ward?: string;
  constituency?: string;
}

function isVoterEligibleForElection(
  voterLocation: VoterLocation,
  election: ElectionCriteria
): boolean {
  switch (election.category) {
    case 'National':
      // All approved voters are eligible
      return true;

    case 'State':
      // Voter's state AND district must match
      return (
        normalizeString(voterLocation.state) === normalizeString(election.state) &&
        normalizeString(voterLocation.district) === normalizeString(election.district)
      );

    case 'Local':
      // Full location match required
      return (
        normalizeString(voterLocation.municipality) === normalizeString(election.municipality) &&
        normalizeString(voterLocation.village) === normalizeString(election.village) &&
        normalizeString(voterLocation.ward) === normalizeString(election.ward) &&
        normalizeString(voterLocation.constituency) === normalizeString(election.constituency)
      );
  }
}

function normalizeString(s?: string): string {
  return (s ?? '').toLowerCase().trim().replace(/\s+/g, ' ');
}
```

**Database-side**: The eligibility filter runs as a PostgreSQL query to avoid loading all elections into memory:

```sql
SELECT e.*
FROM elections e
WHERE e.status IN ('published', 'active')
  AND (
    e.category = 'National'
    OR (
      e.category = 'State'
      AND lower(e.state) = lower($1)          -- voter.state
      AND lower(e.district) = lower($2)       -- voter.district
    )
    OR (
      e.category = 'Local'
      AND lower(e.municipality) = lower($3)
      AND lower(e.village) = lower($4)
      AND lower(e.ward) = lower($5)
      AND lower(e.constituency) = lower($6)
    )
  );
```

---

## Real-Time Features

### Live Statistics (Admin Dashboard)

Admin live stats use a **polling + cache** pattern:

```
Browser → GET /elections/:id/live-stats (every 30s via React Query refetchInterval)
        ↓
API → Redis cache hit?
  → YES: return cached stats (updated every 300s by BullMQ job)
  → NO:  query PostgreSQL replica → cache → return

BullMQ cron job (every 300s):
  SELECT election_candidate_id, SUM(vote_count)
  FROM election_candidates
  WHERE election_id = $1
  GROUP BY election_candidate_id
  → write to Redis key: live_stats:{electionId} (TTL 360s)
```

### Election Lifecycle Scheduler

A BullMQ repeating job runs every 60 seconds:

```typescript
// jobs/electionScheduler.ts
scheduler.add('check-elections', {}, { repeat: { every: 60_000 } });

async function processElectionScheduler() {
  const now = new Date();

  // Activate published elections that have started
  await db.query(`
    UPDATE elections
    SET status = 'active', updated_at = NOW()
    WHERE status = 'published' AND start_time <= $1
  `, [now]);

  // End active elections that have passed end_time
  await db.query(`
    UPDATE elections
    SET status = 'ended', updated_at = NOW()
    WHERE status = 'active' AND end_time <= $1
  `, [now]);
}
```

### WebSocket Path (Future Enhancement)

The architecture supports upgrading live stats to WebSocket via Socket.io. The Redis pub/sub channel `election:{id}:votes` can be subscribed to by the API server and pushed to connected admin clients. This is not required for initial launch given the 300-second stats refresh requirement, but is architecturally possible without schema changes.

---

## Error Handling

### Error Response Format

All errors follow a consistent shape:

```typescript
interface ApiError {
  error: string;          // Human-readable message (no stack traces)
  code: string;           // Machine-readable code: VOTE_ALREADY_CAST
  request_id: string;     // Correlates to audit log entry
  retry_after?: number;   // Seconds, for rate-limited responses
}
```

### Error Classification

| HTTP Status | When | Example |
|---|---|---|
| `400` | Validation failure | Invalid Aadhaar format |
| `401` | JWT missing/invalid | No Authorization header |
| `403` | Insufficient role | Voter accessing admin route |
| `404` | Resource not found | Election ID doesn't exist |
| `409` | Business rule conflict | Already voted in election |
| `422` | Semantic error | Face confidence too low |
| `429` | Rate limit / OTP lock | Too many OTP attempts |
| `500` | Unexpected server error | Database connection lost |
| `503` | Service unavailable | External API down |

### Frontend Error Handling

```typescript
// Global error boundary with React Error Boundary
// API errors surfaced via React Query's onError
// Network failures: retry with exponential backoff (3 attempts)
// Form state preserved on network error (localStorage draft)
// Toast notifications for all user-facing errors
```

---

## Testing Strategy

### Dual Testing Approach

The system combines example-based unit tests for concrete scenarios and property-based tests for universal behavioral guarantees.

**Unit tests** cover:
- Specific API endpoint scenarios (happy path + error cases)
- Authentication flow steps (OTP lockout, JWT expiry)
- Election lifecycle transitions (invalid state changes rejected)
- Candidate management edge cases (cannot remove with votes)
- UI component rendering (Vitest + React Testing Library)

**Property-based tests** cover the correctness properties defined below, using fast-check (TypeScript PBT library), run at minimum 100 iterations each.

**Integration tests** cover:
- End-to-end voting flow against a test database
- External API mocks (Aadhaar, PAN, Face, ECI)
- Kafka/BullMQ job execution
- Redis cache behavior

**Accessibility tests**:
- axe-core automated scan on all pages (target: zero WCAG 2.1 AA violations)
- Keyboard navigation tests for the full voting flow

**Performance tests**:
- k6 load test: 10,000 concurrent users, 2-minute ramp-up
- Target: p95 page load < 2000ms, p99 vote processing < 500ms

### Property-Based Testing Configuration

```typescript
// vitest.config.ts — each PBT suite runs 100+ iterations
import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: { include: ['**/*.pbt.test.ts'] }
});
```

Tag format in test files:
```typescript
// Feature: online-voting-system, Property N: <property text>
```

---

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: OTP Lockout After Threshold

*For any* sequence of OTP submissions where the number of incorrect attempts reaches 3, the system SHALL deny further verification attempts for the session and return a locked status.

**Validates: Requirements 1.4**

### Property 2: Vote Anonymization — No Voter-Choice Link

*For any* vote cast through the system, no database row in `vote_records` SHALL contain a `voter_id` column, ensuring the vote choice cannot be directly linked to the voter's identity.

**Validates: Requirements 24.1, 24.3, 24.4**

### Property 3: One Vote Per Voter Per Election

*For any* voter and election pair, attempting to cast a second vote after `Vote_Cast_Status` is true SHALL always be denied, regardless of the request order or concurrent submissions.

**Validates: Requirements 7.1, 7.2, 7.3, 16.4**

### Property 4: Location Eligibility Is Correct for All Categories

*For any* voter location and election criteria, the eligibility function SHALL return `true` if and only if: the election is National, OR the voter's state and district match a State election, OR the voter's municipality, village, ward, and constituency all match a Local election.

**Validates: Requirements 15.3, 15.4, 15.5**

### Property 5: Election Status Transitions Are Monotonic

*For any* election, the status sequence SHALL only advance through valid transitions: `draft → published → active → ended` (or `published/active → suspended`). No transition backwards or to an invalid state SHALL be accepted.

**Validates: Requirements 18.3, 18.4, 18.5, 19.1, 19.3, 20.1, 20.3**

### Property 6: Verification Steps Are Strictly Sequential

*For any* voter attempting multi-level verification, step N SHALL only be enabled after step N-1 is successfully completed. No step SHALL be skippable or reorderable.

**Validates: Requirements 13.1, 13.2, 13.3, 13.4**

### Property 7: Vote Count Invariant

*For any* election, the sum of `election_candidates.vote_count` across all candidates SHALL equal the count of rows in `vote_records` for that election, at all times after any atomic vote transaction.

**Validates: Requirements 26.2, 26.3**

### Property 8: Voting Eligibility Check Is Conjunctive

*For any* vote attempt, the system SHALL deny the attempt if ANY single eligibility condition fails — registration not approved, incomplete verification, election not active, already voted, or location mismatch. All conditions must pass simultaneously.

**Validates: Requirements 16.1, 16.2, 16.3, 16.4, 16.5**

### Property 9: Audit Log Is Append-Only

*For any* audit log entry written to the system, no subsequent operation SHALL be able to modify or delete that entry, preserving the immutable record.

**Validates: Requirements 9.4, 34.4**

### Property 10: Device Fingerprint Flag Threshold

*For any* device fingerprint hash, if the count of votes associated with that fingerprint in a single election exceeds 3, the system SHALL flag the fingerprint and emit an admin alert. This SHALL hold for any combination of vote submission order.

**Validates: Requirements 8.3, 8.4**

### Property 11: JWT Claims Integrity

*For any* JWT token issued by the system, decoding and verifying the token SHALL produce the exact same `user_id`, `role`, and `exp` values that were embedded at issuance. No claim SHALL be alterable without invalidating the signature.

**Validates: Requirements 5.1, 5.3, 10.3, 11.4**

### Property 12: Face Verification Confidence Threshold

*For any* face verification attempt, the system SHALL mark face verification complete if and only if the face match confidence score is ≥ 85%. For any confidence score below 85%, the attempt SHALL be rejected, regardless of other factors.

**Validates: Requirements 3.4, 3.5**

