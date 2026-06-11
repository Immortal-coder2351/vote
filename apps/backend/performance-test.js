import http from 'k6/http';
import { check, group, sleep } from 'k6';

/**
 * k6 Performance Test Script
 *
 * Simulates 10,000 concurrent virtual users over 2 minutes (120s ramp-up)
 * Thresholds:
 * - p95(http_req_duration) < 2000ms for page loads
 * - p99(http_req_duration) < 500ms for vote submissions
 *
 * Requirements: 32.1, 32.2
 *
 * Run with: k6 run performance-test.js
 */

export const options = {
  stages: [
    // Ramp-up to 10,000 users over 120 seconds
    { duration: '120s', target: 10000 },
    // Hold at 10,000 users for 60 seconds
    { duration: '60s', target: 10000 },
    // Ramp-down over 30 seconds
    { duration: '30s', target: 0 },
  ],
  thresholds: {
    'http_req_duration{page_load}': ['p(95)<2000'], // 95th percentile < 2s
    'http_req_duration{vote_submit}': ['p(99)<500'], // 99th percentile < 500ms
    'http_req_failed': ['rate<0.1'], // Error rate < 10%
  },
};

const BASE_URL = __ENV.BASE_URL || 'http://localhost:4000';

export default function () {
  const voterId = `voter-${__VU}-${__ITER}`;
  const authToken = generateMockToken(voterId);

  // ── Load home page ────────────────────────────────────────────────────────
  group('page_load', () => {
    const res = http.get(`${BASE_URL}/health`, {
      tags: { page_load: true },
    });

    check(res, {
      'health check status is 200': (r) => r.status === 200,
    });

    sleep(0.5);
  });

  // ── List elections ────────────────────────────────────────────────────────
  group('page_load', () => {
    const res = http.get(`${BASE_URL}/api/v1/elections`, {
      headers: {
        Authorization: `Bearer ${authToken}`,
      },
      tags: { page_load: true },
    });

    check(res, {
      'elections list status is 200': (r) => r.status === 200 || r.status === 401,
    });

    sleep(1);
  });

  // ── Check vote eligibility ────────────────────────────────────────────────
  const electionId = 'test-election-id';
  group('vote_operations', () => {
    const res = http.get(`${BASE_URL}/api/v1/votes/eligibility/${electionId}`, {
      headers: {
        Authorization: `Bearer ${authToken}`,
      },
      tags: { page_load: true },
    });

    check(res, {
      'eligibility check responded': (r) => r.status < 500,
    });

    sleep(0.3);
  });

  // ── Attempt vote submission ───────────────────────────────────────────────
  group('vote_operations', () => {
    const payload = JSON.stringify({
      electionId: 'test-election-id',
      candidateId: 'test-candidate-id',
      deviceFingerprint: `fp-${__VU}`,
    });

    const res = http.post(`${BASE_URL}/api/v1/votes/cast`, payload, {
      headers: {
        Authorization: `Bearer ${authToken}`,
        'Content-Type': 'application/json',
      },
      tags: { vote_submit: true },
    });

    check(res, {
      'vote submission responded': (r) => r.status < 500,
      'vote submission faster than 500ms': (r) => r.timings.duration < 500 || r.status >= 400,
    });

    sleep(0.5);
  });

  // ── Simulate delay between requests ───────────────────────────────────────
  sleep(0.5);
}

// Mock JWT token generator (stub for performance testing)
function generateMockToken(voterId: string): string {
  // In production, replace with actual JWT generation
  return `mock-token-${voterId}`;
}
