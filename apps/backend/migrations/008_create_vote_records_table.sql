-- Migration: Create vote_records table
-- Requirements: 9.4, 24.1, 24.3, 32.3

-- Anonymized vote storage — NO voter_id column
-- This table contains the actual votes but cannot be linked back to voters
CREATE TABLE vote_records (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    election_id             UUID NOT NULL REFERENCES elections(id) ON DELETE CASCADE,
    election_candidate_id   UUID NOT NULL REFERENCES election_candidates(id) ON DELETE CASCADE,
    vote_token              VARCHAR(64) NOT NULL UNIQUE,  -- HMAC-SHA256 token
    encrypted_vote          BYTEA NOT NULL,               -- AES-256 encrypted
    encryption_key_id       VARCHAR(128) NOT NULL,        -- KMS key reference
    timestamp               TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Indexes for aggregation and auditing (NO voter_id index - intentional)
CREATE INDEX idx_vote_records_election ON vote_records(election_id);
CREATE INDEX idx_vote_records_ec ON vote_records(election_candidate_id);
CREATE INDEX idx_vote_records_timestamp ON vote_records(timestamp);

-- Comments for documentation
COMMENT ON TABLE vote_records IS 'Anonymized vote storage with no link to voter identity';
COMMENT ON COLUMN vote_records.vote_token IS 'HMAC-SHA256 token for vote integrity verification (not reversible to voter)';
COMMENT ON COLUMN vote_records.encrypted_vote IS 'AES-256 GCM encrypted vote data';
COMMENT ON COLUMN vote_records.encryption_key_id IS 'Reference to KMS encryption key';
