# Database Migrations

This directory contains PostgreSQL migration files for the Online Voting System.

## Migration Files

Migrations are numbered sequentially and should be run in order:

1. `001_create_voters_table.sql` - Core voter identity and registration
2. `002_create_voter_verifications_table.sql` - Multi-level verification tracking
3. `003_create_otp_sessions_table.sql` - OTP verification sessions
4. `004_create_elections_table.sql` - Election events and scheduling
5. `005_create_candidates_table.sql` - Candidate profiles
6. `006_create_election_candidates_table.sql` - Candidate-election assignments
7. `007_create_vote_cast_status_table.sql` - Voter participation tracking (anonymized)
8. `008_create_vote_records_table.sql` - Encrypted vote storage (anonymized)
9. `009_create_audit_logs_table.sql` - Audit trail with yearly partitions (2024-2029)
10. `010_create_device_fingerprints_table.sql` - Device tracking for fraud detection
11. `011_create_admin_users_table.sql` - Administrator accounts
12. `012_create_notifications_table.sql` - Email/SMS notification queue
13. `013_grant_audit_logs_permissions.sql` - Restrict audit log permissions

## Features

### Indexes
All tables include optimized indexes for:
- Registration status lookups
- State/district filtering
- Election status and scheduling
- Vote aggregation and counting
- Audit log filtering
- Device fingerprint tracking

### Partitioning
The `audit_logs` table uses **yearly range partitioning** (2024-2029) for:
- Performance optimization on large datasets
- 5-year audit retention compliance
- Efficient data archival

### Security
- **Vote anonymization**: No direct link between `voters` and `vote_records`
- **Append-only audit logs**: Application user has INSERT-only permissions
- **Encrypted data**: Personal information stored as BYTEA (encrypted outside DB)
- **Hash storage**: Aadhaar, PAN, and Voter ID stored as SHA-256 hashes

## Running Migrations

### Prerequisites
- PostgreSQL 14+ (for `gen_random_uuid()` support)
- Database created: `voting_system`
- Application user created: `voting_app_user`

### Option 1: Using psql

```bash
# Run all migrations in order
for file in apps/backend/migrations/*.sql; do
  echo "Running $file..."
  psql -U postgres -d voting_system -f "$file"
done
```

### Option 2: Individual Migration

```bash
psql -U postgres -d voting_system -f apps/backend/migrations/001_create_voters_table.sql
```

### Option 3: Using Node.js Script

```bash
npm run migrate:up
```

## Creating the Application User

Before running migration 013, create the application database user:

```sql
-- Create application user
CREATE USER voting_app_user WITH PASSWORD 'your_secure_password';

-- Grant schema permissions
GRANT CONNECT ON DATABASE voting_system TO voting_app_user;
GRANT USAGE ON SCHEMA public TO voting_app_user;

-- Grant table permissions (except audit_logs which is restricted in migration 013)
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO voting_app_user;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO voting_app_user;

-- Grant sequence permissions
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO voting_app_user;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO voting_app_user;
```

## Verification

After running migrations, verify the schema:

```sql
-- List all tables
\dt

-- Check partitions
SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename LIKE 'audit_logs_%';

-- Verify indexes
SELECT tablename, indexname FROM pg_indexes WHERE schemaname = 'public' ORDER BY tablename, indexname;

-- Check permissions on audit_logs
SELECT grantee, privilege_type 
FROM information_schema.table_privileges 
WHERE table_name = 'audit_logs' AND grantee = 'voting_app_user';
```

## Requirements Mapping

- **Requirement 9.4**: Comprehensive audit trail with 5-year retention
- **Requirement 24.1**: Vote anonymization through separate tracking tables
- **Requirement 24.3**: Encryption at rest (BYTEA fields for encrypted data)
- **Requirement 32.3**: Indexed queries for performance under high load
- **Requirement 34.4**: Compliance with data protection and audit retention

## Notes

1. **Vote Anonymization**: The `vote_records` table intentionally has NO `voter_id` column. The link between voters and votes is cryptographically broken using one-way tokens.

2. **Audit Log Partitions**: New yearly partitions must be added before the start of each year. Consider setting up a scheduled job for this.

3. **Device Fingerprints**: Automatically flagged when `vote_count > 3` per election for fraud detection.

4. **Timestamps**: All timestamps use `TIMESTAMPTZ` (timestamp with timezone) for global consistency.

5. **UUIDs**: Using `gen_random_uuid()` for better randomness and security compared to `uuid_generate_v4()`.
