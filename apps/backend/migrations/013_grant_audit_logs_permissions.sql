-- Migration: Grant INSERT-only permissions on audit_logs
-- Requirements: 9.4, 24.3, 34.4

-- This migration assumes the application database user is named 'voting_app_user'
-- Adjust the username as needed for your environment

-- Revoke all permissions first to ensure clean state
REVOKE ALL ON TABLE audit_logs FROM voting_app_user;

-- Grant only INSERT permission on audit_logs table
-- No UPDATE or DELETE permissions to ensure append-only integrity
GRANT INSERT ON TABLE audit_logs TO voting_app_user;

-- Grant SELECT permission for reading audit logs
GRANT SELECT ON TABLE audit_logs TO voting_app_user;

-- Grant USAGE on the sequence for id generation
GRANT USAGE ON SEQUENCE audit_logs_id_seq TO voting_app_user;

-- Apply same permissions to all partition tables
GRANT INSERT, SELECT ON TABLE audit_logs_2024 TO voting_app_user;
GRANT INSERT, SELECT ON TABLE audit_logs_2025 TO voting_app_user;
GRANT INSERT, SELECT ON TABLE audit_logs_2026 TO voting_app_user;
GRANT INSERT, SELECT ON TABLE audit_logs_2027 TO voting_app_user;
GRANT INSERT, SELECT ON TABLE audit_logs_2028 TO voting_app_user;
GRANT INSERT, SELECT ON TABLE audit_logs_2029 TO voting_app_user;

-- Comments for documentation
COMMENT ON TABLE audit_logs IS 'SECURITY: INSERT-only permissions ensure append-only audit trail integrity';
