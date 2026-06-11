'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { apiRequest, ApiClientError } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/EmptyState';
import { useAuthStore } from '@/store/auth.store';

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

export default function ElectionsPage() {
  const { isAuthenticated } = useAuthStore();
  const router = useRouter();
  const [elections, setElections] = useState<Election[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedCategory, setSelectedCategory] = useState<string>('All');

  useEffect(() => {
    if (!isAuthenticated()) {
      router.push('/');
      return;
    }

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

  const filteredElections = selectedCategory === 'All'
    ? elections
    : elections.filter((e) => e.category === selectedCategory);

  const statusColor = (status: string) => {
    switch (status) {
      case 'active':
        return 'bg-success/20 text-success';
      case 'published':
        return 'bg-blue-100 text-blue-700';
      case 'ended':
        return 'bg-gray-100 text-gray-700';
      default:
        return 'bg-gray-100 text-gray-700';
    }
  };

  return (
    <div className="min-h-screen bg-gray-50">
      {/* Header */}
      <header className="bg-white shadow">
        <div className="max-w-6xl mx-auto px-4 py-6">
          <h1 className="text-3xl font-bold text-primary">Elections</h1>
          <p className="text-gray-600 mt-2">Browse and participate in elections</p>
        </div>
      </header>

      {/* Content */}
      <main className="max-w-6xl mx-auto px-4 py-8">
        {/* Filters */}
        <div className="bg-white rounded-lg shadow p-4 mb-6">
          <h3 className="font-semibold text-gray-900 mb-3">Filter by Category</h3>
          <div className="flex gap-2 flex-wrap">
            {['All', 'National', 'State', 'Local'].map((cat) => (
              <button
                key={cat}
                onClick={() => setSelectedCategory(cat)}
                className={`px-4 py-2 rounded-lg font-medium transition-colors ${
                  selectedCategory === cat
                    ? 'bg-primary text-white'
                    : 'bg-gray-200 text-gray-900 hover:bg-gray-300'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>
        </div>

        {/* Elections Grid */}
        <div>
          {isLoading ? (
            <div className="text-center py-12">
              <p className="text-gray-600">Loading elections...</p>
            </div>
          ) : error ? (
            <div className="bg-destructive/10 border border-destructive text-destructive p-4 rounded-lg">
              {error}
            </div>
          ) : filteredElections.length === 0 ? (
            <EmptyState
              icon="🗳️"
              title="No Elections Available"
              description="There are no elections matching your current filters."
            />
          ) : (
            <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
              {filteredElections.map((election) => (
                <div
                  key={election.id}
                  className="bg-white rounded-lg shadow hover:shadow-lg transition-shadow p-6"
                >
                  <div className="flex justify-between items-start mb-3">
                    <h3 className="font-bold text-gray-900 flex-1">{election.title ?? election.name}</h3>
                    <span className={`px-3 py-1 rounded-full text-xs font-semibold whitespace-nowrap ml-2 ${statusColor(election.status)}`}>
                      {election.status}
                    </span>
                  </div>

                  <p className="text-sm text-primary font-semibold mb-2">{election.category}</p>
                  <p className="text-sm text-gray-600 mb-4">{election.description}</p>

                  <div className="border-t pt-4 mb-4">
                    <div className="flex justify-between text-sm text-gray-600 mb-2">
                      <span>📋 Candidates: {election.candidate_count}</span>
                      <span>📅 {new Date(election.start_time).toLocaleDateString()}</span>
                    </div>
                  </div>

                  <Button
                    onClick={() => router.push(`/elections/${election.id}`)}
                    className="w-full"
                    disabled={election.status !== 'active'}
                  >
                    {election.status === 'active' ? 'Vote Now' : 'View Details'}
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
