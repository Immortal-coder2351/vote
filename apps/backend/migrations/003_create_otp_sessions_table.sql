-- Migration: Create otp_sessions table
-- Requirements: 9.4, 24.1

CREATE TABLE otp_sessions (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    voter_id        UUID NOT NULL REFERENCES voters(id) ON DELETE CASCADE,
    otp_hash        VARCHAR(64) NOT NULL,     -- bcrypt hash
    purpose         VARCHAR(30) NOT NULL,      -- aadhaar_verify
    attempts        INTEGER NOT NULL DEFAULT 0,
    locked_until    TIMESTAMPTZ,
    expires_at      TIMESTAMPTZ NOT NULL,      -- +300 seconds from creation
    used            BOOLEAN NOT NULL DEFAULT false,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Index for lookup performance
CREATE INDEX idx_otp_sessions_voter_id ON otp_sessions(voter_id);
CREATE INDEX idx_otp_sessions_expires_at ON otp_sessions(expires_at);

-- Comments for documentation
COMMENT ON TABLE otp_sessions IS 'Manages OTP verification sessions with lockout protection';
COMMENT ON COLUMN otp_sessions.otp_hash IS 'bcrypt hash of OTP (never store plaintext)';
COMMENT ON COLUMN otp_sessions.attempts IS 'Failed verification attempts counter';
COMMENT ON COLUMN otp_sessions.locked_until IS 'Timestamp when session lockout expires (after 3 failed attempts)';
COMMENT ON COLUMN otp_sessions.expires_at IS 'OTP expiration time (300 seconds after generation)';
