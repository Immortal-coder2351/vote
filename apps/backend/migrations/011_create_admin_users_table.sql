-- Migration: Create admin_users table
-- Requirements: 9.4, 24.1, 34.4

CREATE TABLE admin_users (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email           VARCHAR(255) UNIQUE NOT NULL,
    password_hash   VARCHAR(255) NOT NULL,       -- bcrypt
    name            VARCHAR(255) NOT NULL,
    is_active       BOOLEAN NOT NULL DEFAULT true,
    last_login_at   TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Indexes for authentication and user management
CREATE INDEX idx_admin_users_email ON admin_users(email);
CREATE INDEX idx_admin_users_is_active ON admin_users(is_active) WHERE is_active = true;

-- Comments for documentation
COMMENT ON TABLE admin_users IS 'Stores administrator user accounts with bcrypt password hashing';
COMMENT ON COLUMN admin_users.password_hash IS 'bcrypt hash of admin password';
COMMENT ON COLUMN admin_users.is_active IS 'Account activation status (false disables login)';
