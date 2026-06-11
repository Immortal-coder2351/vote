'use client';

import { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { apiRequest, ApiClientError } from '@/lib/api';
import { Button } from '@/components/ui/button';

interface Candidate {
  id: string;
  name: string;
  party: string;
  votes: number;
}

interface ElectionResults {
  id: string;
  title: string;
  total_votes: number;
  candidates: Candidate[];
  status: string;
}

export default function ResultsPage() {
  const params = useParams();
  const electionId = params.id as string;
  const router = useRouter();

  const [results, setResults] = useState<ElectionResults | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const fetchResults = async () => {
      try {
        const data = await apiRequest<ElectionResults>(`/results/${electionId}`, {
          method: 'GET',
        });
        setResults(data);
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
  }, [electionId]);

  if (isLoading) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <p className="text-gray-600">Loading results...</p>
      </div>
    );
  }

  if (!results) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="bg-white p-8 rounded-lg shadow text-center">
          <p className="text-destructive mb-4">{error || 'Results not found'}</p>
          <Button onClick={() => router.push('/elections')}>Back to Elections</Button>
        </div>
      </div>
    );
  }

  const maxVotes = Math.max(...results.candidates.map((c) => c.votes), 1);

  return (
    <div className="min-h-screen bg-gray-50">
      {/* Header */}
      <header className="bg-white shadow">
        <div className="max-w-4xl mx-auto px-4 py-6">
          <h1 className="text-3xl font-bold text-primary">{results.title}</h1>
          <p className="text-gray-600 mt-2">Election Results</p>
        </div>
      </header>

      {/* Content */}
      <main className="max-w-4xl mx-auto px-4 py-8">
        <div className="bg-white rounded-lg shadow p-6 mb-6">
          <div className="grid grid-cols-3 gap-4 mb-8">
            <div className="bg-blue-50 p-4 rounded-lg">
              <p className="text-sm text-gray-600">Total Votes</p>
              <p className="text-2xl font-bold text-primary">{results.total_votes}</p>
            </div>
            <div className="bg-green-50 p-4 rounded-lg">
              <p className="text-sm text-gray-600">Candidates</p>
              <p className="text-2xl font-bold text-success">{results.candidates.length}</p>
            </div>
            <div className="bg-purple-50 p-4 rounded-lg">
              <p className="text-sm text-gray-600">Status</p>
              <p className="text-2xl font-bold capitalize text-primary">{results.status}</p>
            </div>
          </div>

          <h2 className="text-xl font-bold text-gray-900 mb-6">Results by Candidate</h2>

          <div className="space-y-4">
            {results.candidates
              .sort((a, b) => b.votes - a.votes)
              .map((candidate) => {
                const percentage = results.total_votes > 0
                  ? Math.round((candidate.votes / results.total_votes) * 100)
                  : 0;
                const barWidth = results.total_votes > 0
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
                        <p className="font-bold text-gray-900">{candidate.votes} votes</p>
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

        <Button onClick={() => router.push('/elections')} className="w-full">
          Back to Elections
        </Button>
      </main>
    </div>
  );
}
