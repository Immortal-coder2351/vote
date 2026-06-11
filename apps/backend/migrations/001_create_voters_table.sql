-- Migration: Create voters table
-- Requirements: 9.4, 24.1, 24.3, 32.3, 34.4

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

-- Indexes for performance optimization
CREATE INDEX idx_voters_registration_status ON voters(registration_status);
CREATE INDEX idx_voters_state_district ON voters(state, district);

-- Comments for documentation
COMMENT ON TABLE voters IS 'Stores registered voter information with encrypted personal data';
COMMENT ON COLUMN voters.name_encrypted IS 'AES-256 GCM encrypted voter name';
COMMENT ON COLUMN voters.dob_encrypted IS 'AES-256 GCM encrypted date of birth';
COMMENT ON COLUMN voters.registration_status IS 'Registration workflow status: pending, approved, or rejected';
