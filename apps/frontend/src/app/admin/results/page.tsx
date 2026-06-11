'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAuthStore } from '@/store/auth.store';
import { apiRequest, ApiClientError } from '@/lib/api';

interface ElectionResult {
  id: string;
  title: string;
  status: string;
  total_votes: number;
  candidates: Array<{
    id: string;
    name: string;
    party: string;
    votes: number;
  }>;
}

export default function AdminResultsPage() {
  const { isAuthenticated, user } = useAuthStore();
  const router = useRouter();
  const [results, setResults] = useState<ElectionResult[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isAuthenticated() || user?.role !== 'admin') {
      router.push('/');
      return;
    }

    const fetchResults = async () => {
      try {
        const data = await apiRequest<{ results: ElectionResult[] }>('/admin/results', {
          method: 'GET',
        });
        setResults(data.results);
      } catch (err) {
        if (err instanceof ApiClientError) {
          setError(err.message || 'Failed to load results');
        } else {
          setError('An error occurred');
        }
      } finally {
        setIsLoading(false);
      }
    };

    fetchResults();
  }, [isAuthenticated, user, router]);

  return (
    <div className="min-h-screen bg-gray-50">
      <main className="max-w-6xl mx-auto px-4 py-8">
        <div className="mb-8">
          <h1 className="text-4xl font-bold text-primary mb-2">Election Results</h1>
          <p className="text-gray-600">View and analyze election results</p>
        </div>

        {error && (
          <div className="bg-destructive/10 border border-destructive text-destructive p-4 rounded-lg mb-6">
            {error}
          </div>
        )}

        {isLoading ? (
          <p className="text-center text-gray-600 py-12">Loading results...</p>
        ) : results.length === 0 ? (
          <div className="bg-white rounded-lg shadow p-8 text-center">
            <p className="text-gray-600">No election results available yet</p>
          </div>
        ) : (
          <div className="space-y-6">
            {results.map((election) => {
              const maxVotes = Math.max(...election.candidates.map((c) => c.votes), 1);
              return (
                <div key={election.id} className="bg-white rounded-lg shadow p-6">
                  <div className="flex justify-between items-start mb-6">
                    <div>
                      <h2 className="text-2xl font-bold text-gray-900">{election.title}</h2>
                      <p className="text-gray-600 text-sm mt-1">Total Votes: {election.total_votes}</p>
                    </div>
                    <span className="px-4 py-2 bg-blue-100 text-blue-800 rounded-full font-semibold text-sm capitalize">
                      {election.status}
                    </span>
                  </div>

                  <div className="space-y-4">
                    {election.candidates
                      .sort((a, b) => b.votes - a.votes)
                      .map((candidate) => {
                        const percentage = election.total_votes > 0
                          ? Math.round((candidate.votes / election.total_votes) * 100)
                          : 0;
                        const barWidth = election.total_votes > 0
                          ? (candidate.votes / maxVotes) * 100
                          : 0;

                        return (
                          <div key={candidate.id} className="space-y-2">
                            <div className="flex justify-between items-center">
                              <div>
                                <h3 className="font-semibold text-gray-900">{candidate.name}</h3>
                                <p className="text-sm text-gray-600">{candidate.party}</p>
                              </div>
                              <div className="text-right">
                                <p className="font-bold text-gray-900">{candidate.votes}</p>
                                <p className="text-sm text-gray-600">{percentage}%</p>
                              </div>
                            </div>
                            <div className="w-full bg-gray-200 rounded-full h-3 overflow-hidden">
                              <div
                                className="bg-primary h-full transition-all duration-500"
                                style={{ width: `${barWidth}%` }}
                              />
                            </div>
                          </div>
                        );
                      })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </main>
    </div>
  );
}
