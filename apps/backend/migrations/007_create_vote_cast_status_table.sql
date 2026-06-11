-- Migration: Create vote_cast_status table
-- Requirements: 9.4, 24.1, 24.3, 32.3

-- Tracks ONLY whether a voter has voted — no vote choice stored here
-- This separation is critical for vote anonymization
CREATE TABLE vote_cast_status (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    voter_id        UUID NOT NULL REFERENCES voters(id) ON DELETE CASCADE,
    election_id     UUID NOT NULL REFERENCES elections(id) ON DELETE CASCADE,
    has_voted       BOOLEAN NOT NULL DEFAULT false,
    voted_at        TIMESTAMPTZ,
    ip_address      INET,
    device_fingerprint_hash VARCHAR(64),
    receipt_id      UUID,                        -- given to voter as proof
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (voter_id, election_id)
);

-- Indexes for fraud prevention and performance
CREATE INDEX idx_vcs_voter_election ON vote_cast_status(voter_id, election_id);
CREATE INDEX idx_vcs_election_id ON vote_cast_status(election_id);
CREATE INDEX idx_vcs_has_voted ON vote_cast_status(has_voted) WHERE has_voted = true;
CREATE INDEX idx_vcs_device_fingerprint ON vote_cast_status(device_fingerprint_hash);

-- Comments for documentation
COMMENT ON TABLE vote_cast_status IS 'Tracks voting status without storing vote choice (critical for anonymization)';
COMMENT ON COLUMN vote_cast_status.has_voted IS 'Boolean flag indicating whether voter has cast their vote';
COMMENT ON COLUMN vote_cast_status.device_fingerprint_hash IS 'Device fingerprint for fraud detection';
COMMENT ON COLUMN vote_cast_status.receipt_id IS 'Unique receipt identifier provided to voter as proof of voting';
