'use client';

import { useEffect, useState } from 'react';
import { useAuthStore } from '@/store/auth.store';
import { useRouter } from 'next/navigation';
import { apiRequest, ApiClientError } from '@/lib/api';
import { Button } from '@/components/ui/button';

interface Election {
  id: string;
  title?: string;
  name?: string;
  description: string | null;
  category: 'National' | 'State' | 'Local';
  status: 'draft' | 'published' | 'active' | 'ended' | 'suspended';
  start_time: string;
  end_time: string;
  candidate_count: number;
}

export default function DashboardPage() {
  const { isAuthenticated, clearAuth } = useAuthStore();
  const router = useRouter();
  const [elections, setElections] = useState<Election[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isAuthenticated()) {
      router.push('/');
      return;
    }

    // Fetch eligible elections
    const fetchElections = async () => {
      try {
        const data = await apiRequest<{ elections: Election[] }>('/elections', {
          method: 'GET',
        });
        setElections(data.elections);
      } catch (err) {
        if (err instanceof ApiClientError) {
          setError(err.message || 'Failed to load elections');
        } else {
          setError('An error occurred');
        }
      } finally {
        setIsLoading(false);
      }
    };

    fetchElections();
  }, [isAuthenticated, router]);

  const handleLogout = () => {
    clearAuth();
    router.push('/');
  };

  return (
    <div className="min-h-screen bg-gray-50">
      {/* Header */}
      <header className="bg-white shadow">
        <div className="max-w-6xl mx-auto px-4 py-6 flex justify-between items-center">
          <h1 className="text-3xl font-bold text-primary">Voter Dashboard</h1>
          <Button onClick={handleLogout} variant="outline">
            Logout
          </Button>
        </div>
      </header>

      {/* Content */}
      <main className="max-w-6xl mx-auto px-4 py-8">
        {/* Verification Status */}
        <div className="bg-white rounded-lg shadow p-6 mb-8">
          <h2 className="text-xl font-semibold text-primary mb-4">Verification Status</h2>
          <div className="grid grid-cols-4 gap-4">
            <div className="text-center p-4 bg-success/10 rounded-lg">
              <p className="text-2xl">✓</p>
              <p className="font-semibold text-success">Aadhaar</p>
            </div>
            <div className="text-center p-4 bg-success/10 rounded-lg">
              <p className="text-2xl">✓</p>
              <p className="font-semibold text-success">PAN</p>
            </div>
            <div className="text-center p-4 bg-success/10 rounded-lg">
              <p className="text-2xl">✓</p>
              <p className="font-semibold text-success">Face</p>
            </div>
            <div className="text-center p-4 bg-success/10 rounded-lg">
              <p className="text-2xl">✓</p>
              <p className="font-semibold text-success">Voter ID</p>
            </div>
          </div>
        </div>

        {/* Elections */}
        <div className="bg-white rounded-lg shadow p-6">
          <h2 className="text-xl font-semibold text-primary mb-6">Eligible Elections</h2>

          {isLoading ? (
            <p className="text-gray-600">Loading elections...</p>
          ) : error ? (
            <p className="text-destructive">{error}</p>
          ) : elections.length === 0 ? (
            <p className="text-gray-600">No eligible elections at this time.</p>
          ) : (
            <div className="grid gap-4 md:grid-cols-2">
              {elections.map((election) => (
                <div key={election.id} className="border border-gray-200 rounded-lg p-4 hover:shadow-md transition-shadow">
                  <div className="flex justify-between items-start mb-3">
                    <div>
                      <h3 className="font-semibold text-gray-900">{election.title ?? election.name}</h3>
                      <p className="text-sm text-gray-600">{election.category} Election</p>
                    </div>
                    <span className={`px-3 py-1 rounded-full text-xs font-semibold ${
                      election.status === 'active'
                        ? 'bg-success/20 text-success'
                        : election.status === 'published'
                          ? 'bg-blue-100 text-blue-700'
                          : 'bg-gray-100 text-gray-700'
                    }`}>
                      {election.status}
                    </span>
                  </div>

                  <p className="text-sm text-gray-600 mb-3">{election.description}</p>

                  <div className="flex items-center justify-between mb-4 text-sm">
                    <span className="text-gray-600">{election.candidate_count} Candidates</span>
                    <span className="text-gray-600">
                      {election.status === 'active' ? 'Active' : `Starts: ${new Date(election.start_time).toLocaleDateString()}`}
                    </span>
                  </div>

                  {election.status === 'active' ? (
                    <Button
                      onClick={() => router.push(`/elections/${election.id}`)}
                      className="w-full"
                    >
                      Vote Now
                    </Button>
                  ) : (
                    <Button variant="outline" disabled className="w-full">
                      {election.status === 'ended' ? 'Election Ended' : 'Not Active'}
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
