'use client';

/**
 * AdminGuard — re-exports the admin route guard from Guards.tsx.
 * Redirects unauthenticated or non-admin users to `/`.
 * Requirements: 10.4, 11.3, 11.5
 */
export { AdminGuard } from '@/components/Guards';
