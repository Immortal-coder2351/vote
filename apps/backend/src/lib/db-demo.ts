/**
 * Demo database adapter — intercepts db.query() calls and routes them
 * to the in-memory demo-store when DEMO_MODE=true.
 *
 * Supports the queries used by: auth, verify, elections, votes, results, admin routes.
 */

import { v4 as uuidv4 } from 'uuid';
import {
  voters, voterVerifications, elections, candidates,
  electionCandidates, voteCastStatus, voteRecords,
  auditLogs, deviceFingerprints, demoNow, demoId,
} from './demo-store';

type Row = Record<string, unknown>;
type QueryResult = { rows: Row[]; rowCount: number };

// ── Query router ──────────────────────────────────────────────────────────────

export async function demoQuery(sql: string, params?: unknown[]): Promise<QueryResult> {
  const s = sql.trim().replace(/\s+/g, ' ').toLowerCase();

  // ── voters table ────────────────────────────────────────────────────────────

  if (s.includes('insert into voters')) {
    const [email, mobile, name_enc, dob_enc, status] = params as string[];
    const id = demoId();
    const now = demoNow();
    voters.set(id, {
      id, email, mobile,
      name_encrypted: name_enc,
      dob_encrypted: dob_enc,
      registration_status: status ?? 'pending',
      state: null, district: null, constituency: null,
      municipality: null, village: null, ward: null,
      created_at: now, updated_at: now,
    });
    return { rows: [{ id, registration_status: status ?? 'pending' }], rowCount: 1 };
  }

  if (s.includes('from voters where email') || s.includes('from voters where id')) {
    const param = params?.[0] as string;
    let found: Row | undefined;
    if (s.includes('email = $1 or mobile = $2')) {
      const [email, mobile] = params as string[];
      found = [...voters.values()].find(v => v.email === email || v.mobile === mobile) as Row | undefined;
    } else if (s.includes('id = $1')) {
      found = voters.get(param) as Row | undefined;
    } else if (s.includes('email = $1')) {
      found = [...voters.values()].find(v => v.email === param) as Row | undefined;
    }
    return { rows: found ? [found] : [], rowCount: found ? 1 : 0 };
  }

  if (s.includes('select') && s.includes('from voters') && s.includes('where id = $1')) {
    const v = voters.get(params?.[0] as string);
    return { rows: v ? [v as Row] : [], rowCount: v ? 1 : 0 };
  }

  if (s.includes('update voters set registration_status')) {
    const [status, id] = params as string[];
    const v = voters.get(id);
    if (v) voters.set(id, { ...v, registration_status: status, updated_at: demoNow() });
    return { rows: [], rowCount: 1 };
  }

  if (s.includes('update voters set') && s.includes('state = $2')) {
    const [id, state, district, constituency, municipality, village, ward] = params as string[];
    const v = voters.get(id);
    if (v) voters.set(id, { ...v, state, district, constituency, municipality, village, ward, updated_at: demoNow() });
    return { rows: [], rowCount: 1 };
  }

  if (s.includes("update voters set registration_status = 'approved'")) {
    const id = params?.[0] as string;
    const v = voters.get(id);
    if (v) voters.set(id, { ...v, registration_status: 'approved', updated_at: demoNow() });
    return { rows: [], rowCount: 1 };
  }

  if (s.includes('count(*) as count from voters')) {
    return { rows: [{ count: String(voters.size) }], rowCount: 1 };
  }

  if (s.includes('select') && s.includes('from voters') && !s.includes('where')) {
    const page = params ? parseInt(params[params.length - 2] as string) || 20 : 20;
    const offset = params ? parseInt(params[params.length - 1] as string) || 0 : 0;
    const rows = [...voters.values()].slice(offset, offset + page);
    return { rows: rows as Row[], rowCount: rows.length };
  }

  // ── voter_verifications table ───────────────────────────────────────────────

  if (s.includes('insert into voter_verifications')) {
    const voterId = params?.[0] as string;
    voterVerifications.set(voterId, {
      voter_id: voterId,
      aadhaar_verified: false, pan_verified: false, face_verified: false, voter_id_verified: false,
      pan_hash: null, voter_id_hash: null,
      aadhaar_verified_at: null, pan_verified_at: null, face_verified_at: null, voter_id_verified_at: null,
      updated_at: demoNow(),
    });
    return { rows: [], rowCount: 1 };
  }

  if (s.includes('from voter_verifications where voter_id = $1')) {
    const vv = voterVerifications.get(params?.[0] as string);
    return { rows: vv ? [vv as Row] : [], rowCount: vv ? 1 : 0 };
  }

  if (s.includes('update voter_verifications')) {
    const id = params?.[0] as string;
    const vv = voterVerifications.get(id);
    if (vv) {
      if (s.includes('aadhaar_verified = true')) {
        voterVerifications.set(id, { ...vv, aadhaar_verified: true, aadhaar_verified_at: demoNow(), updated_at: demoNow() });
      } else if (s.includes('pan_verified = true')) {
        const panHash = params?.[1] as string ?? null;
        voterVerifications.set(id, { ...vv, pan_verified: true, pan_hash: panHash, pan_verified_at: demoNow(), updated_at: demoNow() });
      } else if (s.includes('face_verified = true')) {
        voterVerifications.set(id, { ...vv, face_verified: true, face_verified_at: demoNow(), updated_at: demoNow() });
      } else if (s.includes('voter_id_verified = true')) {
        const hash = params?.[1] as string ?? null;
        voterVerifications.set(id, { ...vv, voter_id_verified: true, voter_id_hash: hash, voter_id_verified_at: demoNow(), updated_at: demoNow() });
      }
    }
    return { rows: [], rowCount: 1 };
  }

  // ── audit_logs table ────────────────────────────────────────────────────────

  if (s.includes('insert into audit_logs')) {
    const entry = { id: demoId(), created_at: demoNow() };
    auditLogs.push(entry as never);
    return { rows: [entry], rowCount: 1 };
  }

  if (s.includes('from audit_logs')) {
    return { rows: auditLogs as never[], rowCount: auditLogs.length };
  }

  // ── elections table ─────────────────────────────────────────────────────────

  if (s.includes('insert into elections')) {
    const id = demoId();
    const now = demoNow();
    const [name, description, category, start_time, end_time,
      state, district, municipality, village, ward, constituency, createdBy] = params as string[];
    elections.set(id, {
      id, name, description: description ?? null, category,
      status: 'draft', start_time, end_time,
      state: state ?? null, district: district ?? null,
      municipality: municipality ?? null, constituency: constituency ?? null,
      result_status: 'pending', winning_candidate_id: null, total_votes: 0,
      eligible_voter_count: null, created_by: createdBy ?? null,
      created_at: now, updated_at: now,
    });
    return { rows: [{ id, status: 'draft' }], rowCount: 1 };
  }

  if (s.includes('select') && s.includes('from elections') && s.includes("status in ('published', 'active')")) {
    const rows = [...elections.values()].filter(e => e.status === 'published' || e.status === 'active');
    return { rows: rows as Row[], rowCount: rows.length };
  }

  if (s.includes('select') && s.includes('from elections') && s.includes('where id = $1')) {
    const e = elections.get(params?.[0] as string);
    return { rows: e ? [e as Row] : [], rowCount: e ? 1 : 0 };
  }

  if (s.includes('select') && s.includes('from elections') && !s.includes('where')) {
    const rows = [...elections.values()];
    return { rows: rows as Row[], rowCount: rows.length };
  }

  if (s.includes('count(*)') && s.includes('from elections') && s.includes("status = 'active'")) {
    const c = [...elections.values()].filter(e => e.status === 'active').length;
    return { rows: [{ count: String(c) }], rowCount: 1 };
  }

  if (s.includes('update elections set status')) {
    const [status, id] = params as string[];
    const e = elections.get(id);
    if (e) elections.set(id, { ...e, status, updated_at: demoNow() });
    return { rows: [], rowCount: 1 };
  }

  if (s.includes("update elections set result_status = 'published'")) {
    const [winnerId, totalVotes, _date, id] = params as [string, number, Date, string];
    const e = elections.get(id);
    if (e) elections.set(id, { ...e, result_status: 'published', winning_candidate_id: winnerId, total_votes: Number(totalVotes), updated_at: demoNow() });
    return { rows: [{ updated_at: demoNow() }], rowCount: 1 };
  }

  if (s.includes('update elections set') && !s.includes('status')) {
    const id = (params as unknown[]).at(-1) as string;
    const e = elections.get(id);
    if (e) elections.set(id, { ...e, updated_at: demoNow() });
    return { rows: [e as Row ?? {}], rowCount: 1 };
  }

  // ── candidates + election_candidates ───────────────────────────────────────

  if (s.includes('insert into candidates')) {
    const [name, party, symbol, bio, photoUrl] = params as string[];
    const id = demoId();
    const now = demoNow();
    candidates.set(id, { id, name, party_affiliation: party, symbol, bio: bio ?? null, photo_url: photoUrl ?? null, created_at: now, updated_at: now });
    return { rows: [{ id }], rowCount: 1 };
  }

  if (s.includes('insert into election_candidates')) {
    const [electionId, candidateId] = params as string[];
    const id = demoId();
    const key = `${electionId}:${candidateId}`;
    if ([...electionCandidates.values()].some(ec => ec.election_id === electionId && ec.candidate_id === candidateId)) {
      const err = Object.assign(new Error('duplicate key'), { code: '23505' });
      throw err;
    }
    electionCandidates.set(id, { id, election_id: electionId, candidate_id: candidateId, vote_count: 0, created_at: demoNow() });
    return { rows: [{ id }], rowCount: 1 };
  }

  if (s.includes('select') && s.includes('from election_candidates') && s.includes('join candidates') && s.includes('where') && s.includes('election_id = $1')) {
    const electionId = params?.[0] as string;
    const rows = [...electionCandidates.values()]
      .filter(ec => ec.election_id === electionId)
      .map(ec => {
        const c = candidates.get(ec.candidate_id);
        return { ...ec, name: c?.name ?? '', party_affiliation: c?.party_affiliation ?? '', candidate_id: ec.candidate_id, vote_count: String(ec.vote_count) };
      });
    return { rows: rows as Row[], rowCount: rows.length };
  }

  if (s.includes('select') && s.includes('from election_candidates') && s.includes('where') && s.includes('election_id = $1') && !s.includes('join')) {
    const electionId = params?.[0] as string;
    const rows = [...electionCandidates.values()].filter(ec => ec.election_id === electionId).map(ec => ({ ...ec, vote_count: String(ec.vote_count) }));
    return { rows: rows as Row[], rowCount: rows.length };
  }

  if (s.includes('select count(*) as count from election_candidates where election_id')) {
    const electionId = params?.[0] as string;
    const count = [...electionCandidates.values()].filter(ec => ec.election_id === electionId).length;
    return { rows: [{ count: String(count) }], rowCount: 1 };
  }

  if (s.includes('update election_candidates set vote_count = vote_count + 1')) {
    const [electionId, candidateId] = params as string[];
    const ec = [...electionCandidates.values()].find(e => e.election_id === electionId && e.candidate_id === candidateId);
    if (ec) electionCandidates.set(ec.id, { ...ec, vote_count: ec.vote_count + 1 });
    return { rows: [], rowCount: 1 };
  }

  if (s.includes('delete from election_candidates')) {
    const [electionId, candidateId] = params as string[];
    const ec = [...electionCandidates.entries()].find(([_, e]) => e.election_id === electionId && e.candidate_id === candidateId);
    if (ec) electionCandidates.delete(ec[0]);
    return { rows: [], rowCount: 1 };
  }

  // ── vote_cast_status ────────────────────────────────────────────────────────

  if (s.includes('insert into vote_cast_status') && s.includes('on conflict')) {
    const [voterId, electionId] = params as string[];
    const key = `${voterId}:${electionId}`;
    const existing = [...voteCastStatus.values()].find(v => v.voter_id === voterId && v.election_id === electionId);
    if (existing) {
      voteCastStatus.set(existing.id, { ...existing, has_voted: true, voted_at: demoNow() });
    } else {
      const id = demoId();
      voteCastStatus.set(id, { id, voter_id: voterId, election_id: electionId, has_voted: true, voted_at: demoNow() });
    }
    return { rows: [], rowCount: 1 };
  }

  if (s.includes('select') && s.includes('from vote_cast_status') && s.includes('voter_id = $1') && s.includes('election_id = $2')) {
    const [voterId, electionId] = params as string[];
    const row = [...voteCastStatus.values()].find(v => v.voter_id === voterId && v.election_id === electionId);
    return { rows: row ? [row as Row] : [], rowCount: row ? 1 : 0 };
  }

  if (s.includes('count(*)') && s.includes('from vote_cast_status') && s.includes('election_id = $1') && s.includes('has_voted = true')) {
    const electionId = params?.[0] as string;
    const count = [...voteCastStatus.values()].filter(v => v.election_id === electionId && v.has_voted).length;
    return { rows: [{ count: String(count) }], rowCount: 1 };
  }

  // ── vote_records ────────────────────────────────────────────────────────────

  if (s.includes('insert into vote_records')) {
    const [electionId, encryptedVote, receiptId] = params as string[];
    const id = demoId();
    voteRecords.set(id, { id, election_id: electionId, encrypted_vote: encryptedVote, receipt_id: receiptId, timestamp: demoNow() });
    return { rows: [], rowCount: 1 };
  }

  if (s.includes('count(*)') && s.includes('from vote_records') && s.includes('election_id = $1')) {
    const electionId = params?.[0] as string;
    const count = [...voteRecords.values()].filter(v => v.election_id === electionId).length;
    return { rows: [{ count: String(count) }], rowCount: 1 };
  }

  if (s.includes('count(*)') && s.includes('from vote_records') && !s.includes('election_id')) {
    return { rows: [{ count: String(voteRecords.size) }], rowCount: 1 };
  }

  // ── device_fingerprints ─────────────────────────────────────────────────────

  if (s.includes('insert into device_fingerprints') && s.includes('on conflict')) {
    const [hash, electionId] = params as string[];
    const key = `${hash}:${electionId}`;
    const existing = [...deviceFingerprints.values()].find(d => d.fingerprint_hash === hash && d.election_id === electionId);
    if (existing) {
      const newCount = existing.vote_count + 1;
      deviceFingerprints.set(existing.id, { ...existing, vote_count: newCount, flagged: newCount > 3, updated_at: demoNow() });
    } else {
      const id = demoId();
      deviceFingerprints.set(id, { id, fingerprint_hash: hash, election_id: electionId, vote_count: 1, flagged: false, created_at: demoNow(), updated_at: demoNow() });
    }
    return { rows: [], rowCount: 1 };
  }

  if (s.includes('from device_fingerprints') && s.includes('flagged = true')) {
    const rows = [...deviceFingerprints.values()].filter(d => d.flagged);
    return { rows: rows as Row[], rowCount: rows.length };
  }

  if (s.includes('count(*)') && s.includes('from device_fingerprints') && s.includes('flagged=true')) {
    const count = [...deviceFingerprints.values()].filter(d => d.flagged).length;
    return { rows: [{ count: String(count) }], rowCount: 1 };
  }

  // ── admin/security stats ────────────────────────────────────────────────────

  if (s.includes('count(*)') && s.includes('from voters') && !s.includes('where')) {
    return { rows: [{ count: String(voters.size) }], rowCount: 1 };
  }

  if (s.includes('count(*)') && s.includes('from vote_cast_status') && s.includes('voter_id')) {
    return { rows: [{ count: '0' }], rowCount: 1 };
  }

  if (s.includes('select 1')) {
    return { rows: [{ '?column?': 1 }], rowCount: 1 };
  }

  // ── Fallback ────────────────────────────────────────────────────────────────
  return { rows: [], rowCount: 0 };
}

/** In-memory transaction client (no real transactions needed) */
export function demoClient() {
  return {
    query: demoQuery,
    release: () => {},
  };
}
