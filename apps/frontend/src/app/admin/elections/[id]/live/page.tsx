'use client';

import { useEffect, useState, useCallback } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useAuthStore } from '@/store/auth.store';
import { apiRequest, ApiClientError } from '@/lib/api';
import { Button } from '@/components/ui/button';

interface CandidateStats {
  candidate_id: string;
  name: string;
  vote_count: number;
}

interface LiveStats {
  election_id: string;
  total_votes: number;
  unique_voters: number;
  eligible_voters: number;
  turnout_percentage: number;
  voting_status: 'not_started' | 'live' | 'ended';
  votes_by_candidate: CandidateStats[];
  served_from_cache: boolean;
}

export default function LiveElectionStatsPage() {
  const params = useParams();
  const electionId = params.id as string;
  const router = useRouter();
  const { isAuthenticated, user } = useAuthStore();

  const [stats, setStats] = useState<LiveStats | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);

  const fetchStats = useCallback(async () => {
    try {
      const data = await apiRequest<LiveStats>(
        `/results/${electionId}/live-stats`,
        { method: 'GET' }
      );
      setStats(data);
      setLastUpdated(new Date());
      setError(null);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message || 'Failed to load live stats');
      } else {
        setError('An error occurred');
      }
    } finally {
      setIsLoading(false);
    }
  }, [electionId]);

  useEffect(() => {
    if (!isAuthenticated() || user?.role !== 'admin') {
      router.push('/');
      return;
    }

    fetchStats();

    // Auto-refresh every 30 seconds (Requirement 17.4)
    const interval = setInterval(fetchStats, 30_000);
    return () => clearInterval(interval);
  }, [isAuthenticated, user, router, fetchStats]);

  const statusColor = (status: string) => {
    switch (status) {
      case 'live': return 'bg-green-100 text-green-800';
      case 'ended': return 'bg-gray-100 text-gray-800';
      default: return 'bg-blue-100 text-blue-800';
    }
  };

  const maxVotes = stats
    ? Math.max(...stats.votes_by_candidate.map((c) => c.vote_count), 1)
    : 1;

  return (
    <div className="min-h-screen bg-gray-50">
      <main className="max-w-4xl mx-auto px-4 py-8">
        <div className="flex justify-between items-center mb-8">
          <div>
            <h1 className="text-4xl font-bold text-primary mb-2">Live Election Stats</h1>
            {lastUpdated && (
              <p className="text-sm text-gray-500">
                Last updated: {lastUpdated.toLocaleTimeString()} · Auto-refreshes every 30s
              </p>
            )}
          </div>
          <div className="flex gap-2">
            <Button onClick={fetchStats} variant="outline" disabled={isLoading}>
              🔄 Refresh
            </Button>
            <Button onClick={() => router.back()} variant="outline">
              ← Back
            </Button>
          </div>
        </div>

        {error && (
          <div className="bg-destructive/10 border border-destructive text-destructive p-4 rounded-lg mb-6">
            {error}
          </div>
        )}

        {isLoading && !stats ? (
          <p className="text-center text-gray-600 py-12">Loading live statistics...</p>
        ) : stats ? (
          <>
            {/* Summary Cards */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-8">
              <div className="bg-white rounded-lg shadow p-4 text-center">
                <p className="text-xs text-gray-500 mb-1">Status</p>
                <span className={`px-3 py-1 rounded-full text-xs font-bold ${statusColor(stats.voting_status)}`}>
                  {stats.voting_status.toUpperCase()}
                </span>
              </div>
              <div className="bg-white rounded-lg shadow p-4 text-center">
                <p className="text-xs text-gray-500 mb-1">Total Votes</p>
                <p className="text-2xl font-bold text-primary">{stats.total_votes}</p>
              </div>
              <div className="bg-white rounded-lg shadow p-4 text-center">
                <p className="text-xs text-gray-500 mb-1">Unique Voters</p>
                <p className="text-2xl font-bold text-secondary">{stats.unique_voters}</p>
              </div>
              <div className="bg-white rounded-lg shadow p-4 text-center">
                <p className="text-xs text-gray-500 mb-1">Turnout</p>
                <p className="text-2xl font-bold text-success">{stats.turnout_percentage}%</p>
              </div>
            </div>

            {/* Candidate Vote Bars */}
            <div className="bg-white rounded-lg shadow p-6">
              <h2 className="text-xl font-bold text-gray-900 mb-6">Votes by Candidate</h2>
              {stats.votes_by_candidate.length === 0 ? (
                <p className="text-gray-500 text-center py-4">No votes cast yet</p>
              ) : (
                <div className="space-y-4">
                  {stats.votes_by_candidate.map((c) => {
                    const pct = stats.total_votes > 0
                      ? Math.round((c.vote_count / stats.total_votes) * 100)
                      : 0;
                    const barWidth = (c.vote_count / maxVotes) * 100;
                    return (
                      <div key={c.candidate_id}>
                        <div className="flex justify-between items-center mb-1">
                          <span className="text-sm font-semibold text-gray-900">{c.name}</span>
                          <span className="text-sm text-gray-600">{c.vote_count} votes ({pct}%)</span>
                        </div>
                        <div className="w-full bg-gray-100 rounded-full h-4 overflow-hidden">
                          <div
                            className="bg-primary h-full rounded-full transition-all duration-500"
                            style={{ width: `${barWidth}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {stats.served_from_cache && (
              <p className="text-xs text-gray-400 text-right mt-2">Served from cache</p>
            )}
          </>
        ) : null}
      </main>
    </div>
  );
}
