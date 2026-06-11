-- Migration: Create elections table
-- Requirements: 9.4, 24.1, 24.3, 32.3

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
    -- Location criteria for eligibility determination
    state           VARCHAR(100),
    district        VARCHAR(100),
    municipality    VARCHAR(100),
    village         VARCHAR(100),
    ward            VARCHAR(50),
    constituency    VARCHAR(100),
    -- Results tracking
    result_status   VARCHAR(20) DEFAULT 'pending'
                    CHECK (result_status IN ('pending','processing','published')),
    winning_candidate_id UUID,
    total_votes     INTEGER NOT NULL DEFAULT 0,
    created_by      UUID NOT NULL,             -- admin user id
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_end_after_start CHECK (end_time > start_time)
);

-- Indexes for query performance
CREATE INDEX idx_elections_status ON elections(status);
CREATE INDEX idx_elections_category ON elections(category);
CREATE INDEX idx_elections_start_time ON elections(start_time);
CREATE INDEX idx_elections_end_time ON elections(end_time);
CREATE INDEX idx_elections_state_district ON elections(state, district);

-- Comments for documentation
COMMENT ON TABLE elections IS 'Stores election events with scheduling, location criteria, and results';
COMMENT ON COLUMN elections.category IS 'Election scope: National, State, or Local';
COMMENT ON COLUMN elections.status IS 'Workflow status: draft, published, active, ended, or suspended';
COMMENT ON COLUMN elections.result_status IS 'Result processing status: pending, processing, or published';
