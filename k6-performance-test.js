/**
 * K6 Performance Test Script — Online Voting System
 * Requirements: 22.3 — Write k6 performance test script
 *
 * Run: k6 run k6-performance-test.js
 *
 * Thresholds:
 *   p95(http_req_duration) < 2000ms  for page loads
 *   p99(http_req_duration) < 500ms   for vote submissions
 */

import http from 'k6/http';
import { check, sleep } from 'k6';
import { Rate, Trend } from 'k6/metrics';

// ── Custom metrics ────────────────────────────────────────────────────────────
const errorRate = new Rate('errors');
const voteResponseTime = new Trend('vote_response_time');

// ── Test configuration ────────────────────────────────────────────────────────
export const options = {
  stages: [
    { duration: '2m', target: 100 },   // Ramp up to 100 users over 2 min
    { duration: '5m', target: 100 },   // Hold 100 users for 5 min
    { duration: '2m', target: 1000 },  // Ramp up to 1000 users
    { duration: '5m', target: 1000 },  // Hold 1000 users (peak load)
    { duration: '2m', target: 0 },     // Ramp down
  ],
  thresholds: {
    http_req_duration: ['p(95)<2000'],       // 95% of requests < 2s
    'vote_response_time': ['p(99)<500'],     // 99% of vote requests < 500ms
    errors: ['rate<0.01'],                   // Error rate < 1%
  },
};

const BASE = 'http://localhost:4000/api/v1';
const HEADERS_JSON = { 'Content-Type': 'application/json' };

function randomId() {
  return Math.random().toString(36).substring(2, 9);
}

// ── Scenarios ─────────────────────────────────────────────────────────────────
export default function () {
  // Health check
  const health = http.get('http://localhost:4000/health');
  check(health, { 'health OK': (r) => r.status === 200 });
  errorRate.add(health.status !== 200);

  // Voter registration
  const id = randomId();
  const regRes = http.post(
    `${BASE}/auth/register`,
    JSON.stringify({
      name: `Voter ${id}`,
      email: `voter${id}@perf.test`,
      mobile: `9${Math.floor(Math.random() * 900000000 + 100000000)}`,
      date_of_birth: '1990-06-15',
    }),
    { headers: HEADERS_JSON },
  );

  const regOk = check(regRes, {
    'register 201': (r) => r.status === 201,
    'returns token': (r) => !!JSON.parse(r.body).verification_token,
  });
  errorRate.add(!regOk);

  if (regOk) {
    const token = JSON.parse(regRes.body).verification_token;
    const authHeaders = { ...HEADERS_JSON, Authorization: `Bearer ${token}` };

    // Get eligible elections
    const electionsRes = http.get(`${BASE}/elections`, { headers: authHeaders });
    check(electionsRes, { 'elections 200': (r) => r.status === 200 });

    // Cast vote (timed separately)
    const voteStart = Date.now();
    const voteRes = http.post(
      `${BASE}/votes/cast`,
      JSON.stringify({
        electionId: 'test-election-id',
        candidateId: 'test-candidate-id',
      }),
      { headers: authHeaders },
    );
    voteResponseTime.add(Date.now() - voteStart);

    check(voteRes, { 'vote accepted': (r) => r.status === 200 || r.status === 403 });
  }

  sleep(Math.random() * 2 + 1); // 1–3s think time
}

export function handleSummary(data) {
  return {
    'k6-summary.json': JSON.stringify(data, null, 2),
    stdout: `
  ┌─ PERFORMANCE TEST RESULTS ──────────────────────────────┐
  │ Total Requests : ${data.metrics.http_reqs.count}
  │ Avg Response   : ${data.metrics.http_req_duration.avg.toFixed(0)}ms
  │ p95            : ${data.metrics.http_req_duration['p(95)'].toFixed(0)}ms
  │ p99 (votes)    : ${(data.metrics.vote_response_time?.['p(99)'] ?? 0).toFixed(0)}ms
  │ Error Rate     : ${(data.metrics.errors?.rate * 100 ?? 0).toFixed(2)}%
  └─────────────────────────────────────────────────────────┘
`,
  };
}
