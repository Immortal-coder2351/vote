-- Migration: Create device_fingerprints table
-- Requirements: 9.4, 24.1, 32.3, 34.4

CREATE TABLE device_fingerprints (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    fingerprint_hash VARCHAR(64) NOT NULL,
    election_id     UUID NOT NULL REFERENCES elections(id) ON DELETE CASCADE,
    vote_count      INTEGER NOT NULL DEFAULT 0,
    flagged         BOOLEAN NOT NULL DEFAULT false,
    flagged_at      TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (fingerprint_hash, election_id)
);

-- Indexes for fraud detection and alerting
CREATE INDEX idx_df_hash_election ON device_fingerprints(fingerprint_hash, election_id);
CREATE INDEX idx_df_flagged ON device_fingerprints(flagged) WHERE flagged = true;
CREATE INDEX idx_df_vote_count ON device_fingerprints(vote_count);

-- Comments for documentation
COMMENT ON TABLE device_fingerprints IS 'Tracks device usage for fraud detection and duplicate vote prevention';
COMMENT ON COLUMN device_fingerprints.fingerprint_hash IS 'SHA-256 hash of device fingerprint (browser + device characteristics)';
COMMENT ON COLUMN device_fingerprints.vote_count IS 'Number of votes cast from this device in this election';
COMMENT ON COLUMN device_fingerprints.flagged IS 'True if device shows suspicious activity (>3 votes per election)';
