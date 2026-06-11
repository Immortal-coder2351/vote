-- Migration: Create candidates table
-- Requirements: 9.4, 24.1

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

-- Index for search performance
CREATE INDEX idx_candidates_name ON candidates(name);
CREATE INDEX idx_candidates_party ON candidates(party_affiliation);

-- Comments for documentation
COMMENT ON TABLE candidates IS 'Stores candidate profiles for assignment to elections';
COMMENT ON COLUMN candidates.symbol IS 'Party symbol image URL or symbol code for ballot display';
