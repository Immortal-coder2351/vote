-- Migration: Create audit_logs table with partitioning
-- Requirements: 9.4, 24.1, 24.3, 32.3, 34.4

-- Append-only table for complete audit trail
-- Partitioned by year for 5-year retention and performance
CREATE TABLE audit_logs (
    id              BIGSERIAL,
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
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);

-- Create yearly partitions (2024-2029) for 5-year retention
CREATE TABLE audit_logs_2024 PARTITION OF audit_logs
    FOR VALUES FROM ('2024-01-01') TO ('2025-01-01');

CREATE TABLE audit_logs_2025 PARTITION OF audit_logs
    FOR VALUES FROM ('2025-01-01') TO ('2026-01-01');

CREATE TABLE audit_logs_2026 PARTITION OF audit_logs
    FOR VALUES FROM ('2026-01-01') TO ('2027-01-01');

CREATE TABLE audit_logs_2027 PARTITION OF audit_logs
    FOR VALUES FROM ('2027-01-01') TO ('2028-01-01');

CREATE TABLE audit_logs_2028 PARTITION OF audit_logs
    FOR VALUES FROM ('2028-01-01') TO ('2029-01-01');

CREATE TABLE audit_logs_2029 PARTITION OF audit_logs
    FOR VALUES FROM ('2029-01-01') TO ('2030-01-01');

-- Indexes for query performance (created on parent table)
CREATE INDEX idx_audit_user_id ON audit_logs(user_id);
CREATE INDEX idx_audit_action_type ON audit_logs(action_type);
CREATE INDEX idx_audit_created_at ON audit_logs(created_at);
CREATE INDEX idx_audit_ip ON audit_logs(ip_address);
CREATE INDEX idx_audit_entity ON audit_logs(entity_type, entity_id);
CREATE INDEX idx_audit_result ON audit_logs(result);

-- Comments for documentation
COMMENT ON TABLE audit_logs IS 'Append-only audit trail for all system actions (5-year retention)';
COMMENT ON COLUMN audit_logs.action_type IS 'Type of action performed (e.g., voter_registered, vote_cast, election_created)';
COMMENT ON COLUMN audit_logs.result IS 'Action result: success, failure, or blocked';
COMMENT ON COLUMN audit_logs.before_value IS 'Entity state before action (for updates)';
COMMENT ON COLUMN audit_logs.after_value IS 'Entity state after action (for creates/updates)';
