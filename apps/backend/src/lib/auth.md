# JWT Authentication Module

## Overview

This module implements JWT authentication with RS256 signing for the Online Voting System. It provides secure session management, role-based access control, and token invalidation capabilities.

## Requirements Coverage

- **Requirement 5.1**: Generate JWT with user_id, role, and expiration_time
- **Requirement 5.2**: Set expiration_time to 3600 seconds from creation
- **Requirement 5.3**: Validate JWT signature and expiration_time on every request
- **Requirement 5.4**: Return authentication error for expired tokens
- **Requirement 5.5**: Invalidate JWT and clear session on logout
- **Requirement 10.3**: Validate JWT role claim for admin access
- **Requirement 10.5**: Log authorization attempts to audit trail
- **Requirement 11.4**: Validate JWT role claim for voter access

## Features

### RS256 Key Pair Generation

The module generates an RS256 (RSA 2048-bit) key pair for JWT signing:

- **Production**: Private key reference stored in AWS KMS / Azure Key Vault
- **Local Development**: Keys generated using `node:crypto` and cached in memory

### JWT Structure

```json
{
  "alg": "RS256",
  "typ": "JWT"
}
.
{
  "sub": "user-id",
  "jti": "unique-token-id",
  "role": "voter" | "admin",
  "iat": 1234567890,
  "exp": 1234571490,
  "verification_complete": true  // optional, voters only
}
.
<RS256 signature>
```

### Token Expiration

All tokens expire 3600 seconds (1 hour) after issuance (`exp = iat + 3600`).

### Token Blacklist

Invalidated tokens are stored in Redis using the `jti` (JWT ID) claim:

```
Key: jwt:blacklist:{jti}
Value: 1
TTL: Time remaining until token expiration
```

## API

### `generateJWT(payload)`

Generates a JWT token with RS256 signature.

**Parameters:**

```typescript
{
  userId: string;
  role: 'voter' | 'admin';
  verificationComplete?: boolean;  // optional, for voters
}
```

**Returns:** `string` - JWT token

**Example:**

```typescript
const token = generateJWT({
  userId: 'voter-123',
  role: 'voter',
  verificationComplete: true
});
```

### `validateJWT` (middleware)

Express middleware that validates JWT from the `Authorization` header.

**Checks:**
1. Authorization header format: `Bearer <token>`
2. RS256 signature validity
3. Token expiration (`exp` claim)
4. Token not in Redis blacklist (`jti` claim)

**On Success:** Attaches user info to `req.user`

```typescript
req.user = {
  id: string;
  role: 'voter' | 'admin';
  jti: string;
  verificationComplete?: boolean;
}
```

**On Failure:** Passes `ApiError` to error handler (401 Unauthorized)

**Example:**

```typescript
app.get('/protected', validateJWT, (req, res) => {
  const userId = req.user.id;
  res.json({ userId });
});
```

### `requireRole(...roles)` (middleware)

Express middleware factory that enforces role-based access control.

**Must be used after `validateJWT` middleware.**

**Parameters:** One or more allowed roles (`'voter'`, `'admin'`)

**Behavior:**
- Allows request if `req.user.role` matches any allowed role
- Logs authorization attempt to audit trail
- Returns 403 Forbidden if role doesn't match
- Returns 401 Unauthorized if user not authenticated

**Example:**

```typescript
// Admin-only route
app.post('/admin/election', validateJWT, requireRole('admin'), (req, res) => {
  // Only admins can access
});

// Multi-role route
app.get('/profile', validateJWT, requireRole('voter', 'admin'), (req, res) => {
  // Both voters and admins can access
});
```

### `invalidateJWT(jti, exp)`

Invalidates a JWT token by adding it to the Redis blacklist.

**Parameters:**
- `jti` (string): Token ID from JWT payload
- `exp` (number): Token expiration timestamp (seconds)

**Behavior:**
- Adds `jti` to Redis with TTL = `exp - now`
- Does nothing if token already expired

**Example:**

```typescript
app.post('/logout', validateJWT, async (req, res) => {
  await invalidateJWT(req.user.jti, req.user.exp);
  res.json({ message: 'Logged out successfully' });
});
```

## Usage Examples

### Basic Protected Route

```typescript
import express from 'express';
import { validateJWT } from './lib/auth';

const app = express();

app.get('/api/voter/profile', validateJWT, (req, res) => {
  const userId = req.user.id;
  // Fetch and return profile
});
```

### Role-Based Route

```typescript
import { validateJWT, requireRole } from './lib/auth';

// Voter-only route
app.post('/api/voter/vote', 
  validateJWT, 
  requireRole('voter'), 
  async (req, res) => {
    // Cast vote
  }
);

// Admin-only route
app.post('/api/admin/election', 
  validateJWT, 
  requireRole('admin'), 
  async (req, res) => {
    // Create election
  }
);
```

### Complete Authentication Flow

```typescript
import { generateJWT, validateJWT, invalidateJWT } from './lib/auth';

// 1. Login - Generate token
app.post('/api/auth/login', async (req, res) => {
  // Verify credentials...
  const token = generateJWT({
    userId: voter.id,
    role: 'voter',
    verificationComplete: true
  });
  
  res.json({ 
    access_token: token,
    expires_in: 3600
  });
});

// 2. Protected requests - Validate token
app.get('/api/voter/elections', validateJWT, async (req, res) => {
  const voterId = req.user.id;
  // Fetch eligible elections
});

// 3. Logout - Invalidate token
app.post('/api/auth/logout', validateJWT, async (req, res) => {
  const exp = Math.floor(Date.now() / 1000) + 3600; // Token exp time
  await invalidateJWT(req.user.jti, exp);
  
  res.json({ message: 'Logged out successfully' });
});
```

## Security Considerations

### RS256 vs HS256

This implementation uses **RS256** (asymmetric) instead of HS256 (symmetric):

- **Private key** signs tokens (kept secure in KMS)
- **Public key** verifies tokens (can be distributed)
- Better security for distributed systems
- Enables key rotation without re-issuing all tokens

### Token Storage

**Never store tokens in:**
- localStorage (vulnerable to XSS)
- Unencrypted cookies

**Recommended:**
- HttpOnly, Secure, SameSite cookies
- Memory storage for SPA applications
- Encrypted storage for mobile apps

### Token Expiration

- Tokens expire after 1 hour (3600 seconds)
- Expired tokens are automatically rejected
- Implement refresh token mechanism for extended sessions

### Blacklist Management

- Redis TTL automatically cleans up expired blacklist entries
- No manual cleanup required
- Memory efficient (only stores invalidated tokens)

## Error Handling

All authentication errors return proper HTTP status codes:

| Error | Status | Code |
|-------|--------|------|
| Missing Authorization header | 401 | `MISSING_TOKEN` |
| Invalid token format | 401 | `INVALID_TOKEN` |
| Invalid signature | 401 | `INVALID_SIGNATURE` |
| Token expired | 401 | `TOKEN_EXPIRED` |
| Token revoked (blacklisted) | 401 | `TOKEN_REVOKED` |
| Missing authentication | 401 | `AUTHENTICATION_REQUIRED` |
| Insufficient permissions | 403 | `INSUFFICIENT_PERMISSIONS` |

**Example Error Response:**

```json
{
  "error": "Token expired",
  "code": "TOKEN_EXPIRED",
  "request_id": "uuid"
}
```

## Audit Logging

All authorization checks are logged to the audit trail with:

- User ID and role
- Action type: `authorization_check`
- Route path and HTTP method
- Required roles
- Result: `success` or `failure`
- IP address and user agent
- Timestamp

This satisfies **Requirement 10.5** for comprehensive authorization logging.

## Testing

### Unit Tests

Run unit tests:

```bash
npm run test -- src/lib/auth.test.ts
```

**Coverage:**
- JWT generation and structure
- Token expiration (3600 seconds)
- Signature verification (RS256)
- Token validation middleware
- Role-based access control
- Token invalidation (blacklist)
- Edge cases

### Integration Tests

Run integration tests:

```bash
npm run test -- src/lib/auth.integration.test.ts
```

**Coverage:**
- Complete Express request flow
- Public vs protected routes
- Role-based routing
- Token invalidation (logout)
- Error handling
- JWT payload attributes

## Production Considerations

### Key Management Service (KMS)

For production deployment, replace local key generation with KMS:

**AWS KMS:**

```typescript
import { KMSClient, SignCommand, GetPublicKeyCommand } from '@aws-sdk/client-kms';

const kms = new KMSClient({ region: 'us-east-1' });

async function signWithKMS(payload: string): Promise<string> {
  const command = new SignCommand({
    KeyId: process.env.KMS_KEY_ID,
    Message: Buffer.from(payload),
    SigningAlgorithm: 'RSASSA_PKCS1_V1_5_SHA_256',
  });
  const response = await kms.send(command);
  return Buffer.from(response.Signature!).toString('base64url');
}
```

**Azure Key Vault:**

```typescript
import { CryptographyClient } from '@azure/keyvault-keys';

const client = new CryptographyClient(keyUrl, credential);

async function signWithAzure(payload: string): Promise<string> {
  const result = await client.sign('RS256', Buffer.from(payload));
  return Buffer.from(result.result).toString('base64url');
}
```

### Redis Configuration

Production Redis should have:
- **Persistence**: RDB + AOF for durability
- **High Availability**: Redis Sentinel or Cluster
- **TLS**: Encrypted connections
- **Authentication**: Strong password

```typescript
const redis = new Redis({
  host: process.env.REDIS_HOST,
  port: 6379,
  password: process.env.REDIS_PASSWORD,
  tls: {
    rejectUnauthorized: true,
  },
  sentinels: [
    { host: 'sentinel1', port: 26379 },
    { host: 'sentinel2', port: 26379 },
  ],
  name: 'mymaster',
});
```

### Monitoring

Monitor authentication metrics:

- Token generation rate
- Token validation failures
- Blacklist size
- Average token TTL
- Authorization failures by role

## Migration Path

To migrate existing sessions to RS256:

1. Deploy new auth module alongside existing system
2. Issue new RS256 tokens on next login
3. Support both token types during transition period
4. Deprecate old tokens after migration window
5. Remove legacy auth code

## Related Modules

- `lib/redis.ts` - Redis client configuration
- `lib/errors.ts` - API error definitions
- `lib/audit.ts` - Audit logging
- `lib/logger.ts` - Application logging
