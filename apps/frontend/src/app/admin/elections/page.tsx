'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAuthStore } from '@/store/auth.store';
import { apiRequest, ApiClientError } from '@/lib/api';
import { Button } from '@/components/ui/button';
import Link from 'next/link';

interface Election {
  id: string;
  title: string;
  description: string;
  category: 'National' | 'State' | 'Local';
  status: 'draft' | 'published' | 'active' | 'ended' | 'suspended';
  start_time: string;
  end_time: string;
  candidate_count: number;
  vote_count: number;
}

export default function AdminElectionsPage() {
  const { isAuthenticated, user } = useAuthStore();
  const router = useRouter();
  const [elections, setElections] = useState<Election[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<string>('all');

  useEffect(() => {
    if (!isAuthenticated() || user?.role !== 'admin') {
      router.push('/');
      return;
    }

    const fetchElections = async () => {
      try {
        const data = await apiRequest<{ elections: Election[] }>('/admin/elections', {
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
  }, [isAuthenticated, user, router]);

  const filteredElections = filter === 'all'
    ? elections
    : elections.filter((e) => e.status === filter);

  const statusColor = (status: string) => {
    switch (status) {
      case 'active':
        return 'bg-green-100 text-green-800';
      case 'published':
        return 'bg-blue-100 text-blue-800';
      case 'draft':
        return 'bg-gray-100 text-gray-800';
      case 'ended':
        return 'bg-purple-100 text-purple-800';
      case 'suspended':
        return 'bg-red-100 text-red-800';
      default:
        return 'bg-gray-100 text-gray-800';
    }
  };

  return (
    <div className="min-h-screen bg-gray-50">
      <main className="max-w-6xl mx-auto px-4 py-8">
        <div className="flex justify-between items-center mb-8">
          <div>
            <h1 className="text-4xl font-bold text-primary mb-2">Elections Management</h1>
            <p className="text-gray-600">Create and manage elections</p>
          </div>
          <Button asChild>
            <Link href="/admin/elections/new">➕ Create Election</Link>
          </Button>
        </div>

        {error && (
          <div className="bg-destructive/10 border border-destructive text-destructive p-4 rounded-lg mb-6">
            {error}
          </div>
        )}

        {/* Filters */}
        <div className="bg-white rounded-lg shadow p-4 mb-6">
          <h3 className="font-semibold text-gray-900 mb-3">Filter by Status</h3>
          <div className="flex gap-2 flex-wrap">
            {['all', 'draft', 'published', 'active', 'ended', 'suspended'].map((status) => (
              <button
                key={status}
                onClick={() => setFilter(status)}
                className={`px-4 py-2 rounded-lg font-medium transition-colors capitalize ${
                  filter === status
                    ? 'bg-primary text-white'
                    : 'bg-gray-200 text-gray-900 hover:bg-gray-300'
                }`}
              >
                {status}
              </button>
            ))}
          </div>
        </div>

        {isLoading ? (
          <p className="text-center text-gray-600 py-12">Loading elections...</p>
        ) : filteredElections.length === 0 ? (
          <div className="bg-white rounded-lg shadow p-8 text-center">
            <p className="text-gray-600 mb-4">No elections found</p>
            <Button asChild>
              <Link href="/admin/elections/new">Create First Election</Link>
            </Button>
          </div>
        ) : (
          <div className="bg-white rounded-lg shadow overflow-hidden">
            <table className="w-full">
              <thead className="bg-gray-100 border-b">
                <tr>
                  <th className="px-6 py-3 text-left text-sm font-semibold text-gray-900">Title</th>
                  <th className="px-6 py-3 text-left text-sm font-semibold text-gray-900">Category</th>
                  <th className="px-6 py-3 text-left text-sm font-semibold text-gray-900">Status</th>
                  <th className="px-6 py-3 text-left text-sm font-semibold text-gray-900">Candidates</th>
                  <th className="px-6 py-3 text-left text-sm font-semibold text-gray-900">Votes</th>
                  <th className="px-6 py-3 text-left text-sm font-semibold text-gray-900">Dates</th>
                  <th className="px-6 py-3 text-left text-sm font-semibold text-gray-900">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {filteredElections.map((election) => (
                  <tr key={election.id} className="hover:bg-gray-50">
                    <td className="px-6 py-4 text-sm font-medium text-gray-900">{election.title}</td>
                    <td className="px-6 py-4 text-sm text-gray-600">{election.category}</td>
                    <td className="px-6 py-4 text-sm">
                      <span className={`px-3 py-1 rounded-full text-xs font-semibold ${statusColor(election.status)}`}>
                        {election.status}
                      </span>
                    </td>
                    <td className="px-6 py-4 text-sm text-gray-600">{election.candidate_count}</td>
                    <td className="px-6 py-4 text-sm text-gray-600">{election.vote_count}</td>
                    <td className="px-6 py-4 text-sm text-gray-600">
                      <div className="text-xs">
                        <p>{new Date(election.start_time).toLocaleDateString()}</p>
                      </div>
                    </td>
                    <td className="px-6 py-4 text-sm">
                      <div className="flex gap-2">
                        <Button asChild size="sm" variant="outline">
                          <Link href={`/admin/elections/${election.id}`}>Edit</Link>
                        </Button>
                        <Button asChild size="sm" variant="outline">
                          <Link href={`/admin/elections/${election.id}/candidates`}>Candidates</Link>
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </main>
    </div>
  );
}
