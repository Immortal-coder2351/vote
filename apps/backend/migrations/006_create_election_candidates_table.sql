-- Migration: Create election_candidates table
-- Requirements: 9.4, 24.1, 32.3

CREATE TABLE election_candidates (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    election_id     UUID NOT NULL REFERENCES elections(id) ON DELETE CASCADE,
    candidate_id    UUID NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
    vote_count      INTEGER NOT NULL DEFAULT 0,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (election_id, candidate_id)
);

-- Indexes for query performance
CREATE INDEX idx_ec_election_id ON election_candidates(election_id);
CREATE INDEX idx_ec_candidate_id ON election_candidates(candidate_id);
CREATE INDEX idx_ec_vote_count ON election_candidates(vote_count);

-- Comments for documentation
COMMENT ON TABLE election_candidates IS 'Junction table linking candidates to elections with vote counts';
COMMENT ON COLUMN election_candidates.vote_count IS 'Aggregated vote count for this candidate in this election';
