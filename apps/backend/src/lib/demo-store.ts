/**
 * Demo in-memory store for development without PostgreSQL.
 * Activated when DEMO_MODE=true in environment.
 *
 * This replaces the PostgreSQL db.query() calls so the full voter
 * registration → verification → voting flow works without any database.
 */
import { v4 as uuidv4 } from 'uuid';
import { logger } from './logger';

export const DEMO_MODE = process.env['DEMO_MODE'] === 'true' || process.env['NODE_ENV'] === 'demo';

if (DEMO_MODE) {
  logger.warn('⚠️  DEMO_MODE active — using in-memory storage. Data will be lost on restart.');
}

// ── In-memory tables ──────────────────────────────────────────────────────────

export const voters = new Map<string, {
  id: string;
  email: string;
  mobile: string;
  name_encrypted: string;
  dob_encrypted: string;
  registration_status: string;
  state: string | null;
  district: string | null;
  constituency: string | null;
  municipality: string | null;
  village: string | null;
  ward: string | null;
  created_at: string;
  updated_at: string;
}>();

export const voterVerifications = new Map<string, {
  voter_id: string;
  aadhaar_verified: boolean;
  pan_verified: boolean;
  pan_hash: string | null;
  face_verified: boolean;
  voter_id_verified: boolean;
  voter_id_hash: string | null;
  aadhaar_verified_at: string | null;
  pan_verified_at: string | null;
  face_verified_at: string | null;
  voter_id_verified_at: string | null;
  updated_at: string;
}>();

export const elections = new Map<string, {
  id: string;
  name: string;
  description: string | null;
  category: string;
  status: string;
  start_time: string;
  end_time: string;
  state: string | null;
  district: string | null;
  municipality: string | null;
  constituency: string | null;
  result_status: string;
  winning_candidate_id: string | null;
  total_votes: number;
  eligible_voter_count: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}>();

export const candidates = new Map<string, {
  id: string;
  name: string;
  party_affiliation: string;
  symbol: string;
  bio: string | null;
  photo_url: string | null;
  created_at: string;
  updated_at: string;
}>();

export const electionCandidates = new Map<string, {
  id: string;
  election_id: string;
  candidate_id: string;
  vote_count: number;
  created_at: string;
}>();

export const voteCastStatus = new Map<string, {
  id: string;
  voter_id: string;
  election_id: string;
  has_voted: boolean;
  voted_at: string | null;
}>();

export const voteRecords = new Map<string, {
  id: string;
  election_id: string;
  encrypted_vote: string;
  receipt_id: string;
  timestamp: string;
}>();

export const auditLogs: Array<{
  id: string;
  user_id: string | null;
  user_role: string | null;
  action_type: string;
  entity_type: string | null;
  entity_id: string | null;
  before_value: unknown;
  after_value: unknown;
  ip_address: string | null;
  user_agent: string | null;
  device_fingerprint_hash: string | null;
  result: string;
  metadata: unknown;
  created_at: string;
}> = [];

export const deviceFingerprints = new Map<string, {
  id: string;
  fingerprint_hash: string;
  election_id: string;
  vote_count: number;
  flagged: boolean;
  created_at: string;
  updated_at: string;
}>();

// ── Helper functions ──────────────────────────────────────────────────────────

export function demoNow() {
  return new Date().toISOString();
}

export function demoId() {
  return uuidv4();
}

// Pre-seed a demo admin election for testing
function seedDemoData() {
  const electionId = 'demo-election-001';
  const cand1Id = 'demo-candidate-001';
  const cand2Id = 'demo-candidate-002';
  const ec1Id = 'demo-ec-001';
  const ec2Id = 'demo-ec-002';

  if (!elections.has(electionId)) {
    elections.set(electionId, {
      id: electionId,
      name: 'Demo General Election 2025',
      description: 'A demonstration election for testing the system',
      category: 'National',
      status: 'active',
      start_time: new Date(Date.now() - 3600_000).toISOString(),
      end_time: new Date(Date.now() + 86400_000).toISOString(),
      state: null,
      district: null,
      municipality: null,
      constituency: null,
      result_status: 'pending',
      winning_candidate_id: null,
      total_votes: 0,
      eligible_voter_count: null,
      created_by: null,
      created_at: demoNow(),
      updated_at: demoNow(),
    });

    candidates.set(cand1Id, {
      id: cand1Id,
      name: 'Priya Verma',
      party_affiliation: 'National Progressive Party',
      symbol: '🌸',
      bio: 'Experienced leader committed to digital governance',
      photo_url: null,
      created_at: demoNow(),
      updated_at: demoNow(),
    });

    candidates.set(cand2Id, {
      id: cand2Id,
      name: 'Rahul Kumar',
      party_affiliation: 'Democratic Alliance',
      symbol: '⚡',
      bio: 'Champion of rural development and education',
      photo_url: null,
      created_at: demoNow(),
      updated_at: demoNow(),
    });

    electionCandidates.set(ec1Id, {
      id: ec1Id,
      election_id: electionId,
      candidate_id: cand1Id,
      vote_count: 0,
      created_at: demoNow(),
    });

    electionCandidates.set(ec2Id, {
      id: ec2Id,
      election_id: electionId,
      candidate_id: cand2Id,
      vote_count: 0,
      created_at: demoNow(),
    });

    logger.info('Demo data seeded: 1 active election with 2 candidates');
  }
}

if (DEMO_MODE) {
  seedDemoData();
}
