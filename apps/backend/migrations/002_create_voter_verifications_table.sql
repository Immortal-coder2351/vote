-- Migration: Create voter_verifications table
-- Requirements: 9.4, 24.1, 24.3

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

-- Index for foreign key performance
CREATE INDEX idx_voter_verifications_voter_id ON voter_verifications(voter_id);

-- Comments for documentation
COMMENT ON TABLE voter_verifications IS 'Tracks multi-level identity verification status (Aadhaar, PAN, Face, Voter ID)';
COMMENT ON COLUMN voter_verifications.aadhaar_hash IS 'SHA-256 hash of Aadhaar number (never store plaintext)';
COMMENT ON COLUMN voter_verifications.pan_hash IS 'SHA-256 hash of PAN number';
COMMENT ON COLUMN voter_verifications.voter_id_hash IS 'SHA-256 hash of Voter ID number';
