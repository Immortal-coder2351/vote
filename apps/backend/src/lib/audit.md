# Audit Service

The Audit Service provides append-only logging for all system actions in the Online Voting System. It enforces security and compliance requirements by creating immutable audit trails.

## Requirements Addressed

- **Requirement 9.1**: Log all user actions with user_id, action_type, timestamp, IP_address, and result
- **Requirement 9.2**: Log vote events without storing voter identity with vote choice
- **Requirement 9.3**: Log admin modifications with before/after values
- **Requirement 9.4**: Store audit logs in append-only data store (INSERT only, no UPDATE/DELETE)
- **Requirement 9.5**: Support filtering by user_id, action_type, timestamp range, and IP_address
- **Requirement 34.4**: Maintain audit logs for 5 years (enforced by partitioned table structure)

## Features

### Append-Only Enforcement

The audit service enforces the append-only invariant at multiple levels:

1. **Application Level**: The `auditLog.create()` method only performs INSERT operations
2. **Database Level**: Database permissions (configured in migration `013_grant_audit_logs_permissions.sql`) restrict the application user to INSERT-only access
3. **Schema Level**: Table is partitioned by year for efficient 5-year retention

### Automatic Error Logging

All errors handled by the Express error handler are automatically logged to the audit trail. This ensures complete visibility into system failures without manual intervention.

## API

### `auditLog.create(entry, client?)`

Creates a new audit log entry. This method only performs INSERT operations.

#### Parameters

- `entry`: AuditLogEntry - The audit log entry to create
- `client?`: PoolClient (optional) - Database client for transaction support

#### AuditLogEntry Structure

```typescript
interface AuditLogEntry {
  user_id?: string | null;              // User who performed the action
  user_role?: string | null;            // User's role (voter, admin)
  action_type: string;                  // Type of action (e.g., 'vote_cast', 'election_created')
  entity_type?: string | null;          // Type of entity affected (e.g., 'vote', 'election')
  entity_id?: string | null;            // ID of the affected entity
  before_value?: Record<string, unknown> | null;  // Entity state before action
  after_value?: Record<string, unknown> | null;   // Entity state after action
  ip_address?: string | null;           // IP address of the request
  user_agent?: string | null;           // User agent string
  device_fingerprint_hash?: string | null;  // Device fingerprint hash
  result: 'success' | 'failure' | 'blocked';  // Action result
  metadata?: Record<string, unknown> | null;  // Additional metadata
}
```

#### Example Usage

```typescript
import { auditLog } from './lib/audit';

// Log a successful vote cast
await auditLog.create({
  user_id: '123e4567-e89b-12d3-a456-426614174000',
  user_role: 'voter',
  action_type: 'vote_cast',
  entity_type: 'vote',
  entity_id: '223e4567-e89b-12d3-a456-426614174000',
  ip_address: '192.168.1.1',
  user_agent: 'Mozilla/5.0',
  device_fingerprint_hash: 'abc123def456',
  result: 'success',
  metadata: {
    election_id: '323e4567-e89b-12d3-a456-426614174000',
  }
});

// Log a failed authentication attempt
await auditLog.create({
  user_id: null,  // No user ID for failed auth
  user_role: null,
  action_type: 'login_failed',
  entity_type: 'auth',
  ip_address: '192.168.1.100',
  result: 'failure',
  metadata: {
    reason: 'invalid_credentials',
    email: 'user@example.com'
  }
});

// Log an admin action with before/after values
await auditLog.create({
  user_id: '456e4567-e89b-12d3-a456-426614174000',
  user_role: 'admin',
  action_type: 'election_status_changed',
  entity_type: 'election',
  entity_id: '789e4567-e89b-12d3-a456-426614174000',
  before_value: { status: 'draft' },
  after_value: { status: 'published' },
  ip_address: '192.168.1.200',
  result: 'success'
});

// Use within a transaction
const client = await db.connect();
try {
  await client.query('BEGIN');
  
  // Perform some database operations...
  
  // Log the action using the same transaction
  await auditLog.create({
    action_type: 'batch_operation',
    result: 'success'
  }, client);
  
  await client.query('COMMIT');
} catch (error) {
  await client.query('ROLLBACK');
  throw error;
} finally {
  client.release();
}
```

### `auditLog.query(options?)`

Query audit logs with filtering and pagination support.

#### Parameters

- `options?`: AuditLogQueryOptions - Query filter options

#### AuditLogQueryOptions

```typescript
interface AuditLogQueryOptions {
  user_id?: string;          // Filter by user ID
  action_type?: string;      // Filter by action type
  from?: Date;               // Start of date range
  to?: Date;                 // End of date range
  ip_address?: string;       // Filter by IP address
  page?: number;             // Page number (default: 1)
  limit?: number;            // Items per page (default: 50, max: 100)
}
```

#### Returns

```typescript
interface AuditLogQueryResult {
  logs: Array<{
    id: string;
    user_id: string | null;
    user_role: string | null;
    action_type: string;
    entity_type: string | null;
    entity_id: string | null;
    before_value: Record<string, unknown> | null;
    after_value: Record<string, unknown> | null;
    ip_address: string | null;
    user_agent: string | null;
    device_fingerprint_hash: string | null;
    result: string;
    metadata: Record<string, unknown> | null;
    created_at: Date;
  }>;
  total: number;    // Total count of matching logs
  page: number;     // Current page number
  limit: number;    // Items per page
}
```

#### Example Usage

```typescript
import { auditLog } from './lib/audit';

// Query all audit logs for a specific user
const userLogs = await auditLog.query({
  user_id: '123e4567-e89b-12d3-a456-426614174000'
});

// Query vote cast events
const voteLogs = await auditLog.query({
  action_type: 'vote_cast',
  page: 1,
  limit: 50
});

// Query logs by IP address
const ipLogs = await auditLog.query({
  ip_address: '192.168.1.100'
});

// Query logs in a date range
const dateRangeLogs = await auditLog.query({
  from: new Date('2024-01-01'),
  to: new Date('2024-12-31')
});

// Query with multiple filters
const complexQuery = await auditLog.query({
  user_id: '123e4567-e89b-12d3-a456-426614174000',
  action_type: 'vote_cast',
  from: new Date('2024-04-01'),
  to: new Date('2024-04-30'),
  page: 1,
  limit: 20
});

console.log(`Found ${complexQuery.total} matching logs`);
console.log(`Showing page ${complexQuery.page} of ${Math.ceil(complexQuery.total / complexQuery.limit)}`);

// Process the results
for (const log of complexQuery.logs) {
  console.log(`[${log.created_at}] ${log.action_type} - ${log.result}`);
  if (log.metadata) {
    console.log('  Metadata:', log.metadata);
  }
}
```

## Integration with Error Handler

The audit service is automatically integrated with the Express global error handler. All errors (both `ApiError` instances and unhandled errors) are logged to the audit trail with:

- User information (if authenticated)
- Request details (method, path, IP, user agent)
- Error details (code, message, status)

This ensures complete visibility into system failures for debugging and security monitoring.

```typescript
// Error handler automatically logs all errors
export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  // ... error processing ...
  
  // Automatically log to audit trail
  auditLog.create({
    user_id: userId,
    user_role: userRole,
    action_type: err instanceof ApiError ? 'api_error' : 'unhandled_error',
    result: 'failure',
    metadata: {
      error_code: err instanceof ApiError ? err.code : 'INTERNAL_ERROR',
      request_id: requestId,
      method: req.method,
      path: req.path
    }
  }).catch(/* log audit failure */);
}
```

## Database Schema

The audit_logs table is partitioned by year for efficient long-term storage:

```sql
CREATE TABLE audit_logs (
    id              BIGSERIAL,
    user_id         UUID,
    user_role       VARCHAR(20),
    action_type     VARCHAR(100) NOT NULL,
    entity_type     VARCHAR(50),
    entity_id       UUID,
    before_value    JSONB,
    after_value     JSONB,
    ip_address      INET,
    user_agent      TEXT,
    device_fingerprint_hash VARCHAR(64),
    result          VARCHAR(20) NOT NULL,
    metadata        JSONB,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);
```

Partitions are created for years 2024-2029, supporting the 5-year retention requirement.

## Security Considerations

1. **Append-Only**: Database permissions prevent UPDATE and DELETE operations on audit logs
2. **No Voter-Choice Link**: Vote cast events log the event without linking voter identity to vote choice (Requirement 9.2)
3. **Error Logging**: All errors are logged but technical details are never exposed to clients (Requirement 31.2)
4. **Transaction Support**: Audit logs can be created within transactions to ensure atomicity with business operations

## Testing

The audit service includes comprehensive tests:

- **Unit Tests** (`audit.test.ts`): Full database integration tests covering all functionality
- **Integration Tests** (`audit-integration.test.ts`): Type safety and API structure validation

Run tests:

```bash
# Run unit tests (requires database)
npm test -- audit.test.ts

# Run integration tests (type safety only)
npm test -- audit-integration.test.ts
```

## Common Action Types

Here are recommended action types for consistency:

### Authentication
- `login_success`
- `login_failed`
- `logout`
- `token_refresh`

### Verification
- `aadhaar_otp_sent`
- `aadhaar_verified`
- `aadhaar_failed`
- `pan_verified`
- `face_verified`
- `voter_id_verified`

### Voter Management
- `voter_registered`
- `voter_approved`
- `voter_rejected`

### Elections
- `election_created`
- `election_updated`
- `election_published`
- `election_suspended`
- `election_activated`
- `election_ended`

### Voting
- `vote_cast`
- `vote_attempt_blocked`

### Results
- `results_published`
- `results_exported`

### Security
- `device_flagged`
- `suspicious_activity_detected`

### Errors
- `api_error`
- `unhandled_error`
