'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAuthStore } from '@/store/auth.store';
import { apiRequest, ApiClientError } from '@/lib/api';
import { Button } from '@/components/ui/button';

interface Voter {
  id: string;
  email: string;
  mobile: string;
  registration_status: 'pending' | 'approved' | 'rejected';
  verification_complete: boolean;
  created_at: string;
}

export default function AdminVotersPage() {
  const { isAuthenticated, user } = useAuthStore();
  const router = useRouter();
  const [voters, setVoters] = useState<Voter[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<string>('all');

  useEffect(() => {
    if (!isAuthenticated() || user?.role !== 'admin') {
      router.push('/');
      return;
    }

    const fetchVoters = async () => {
      try {
        const data = await apiRequest<{ voters: Voter[] }>('/admin/voters', {
          method: 'GET',
        });
        setVoters(data.voters);
      } catch (err) {
        if (err instanceof ApiClientError) {
          setError(err.message || 'Failed to load voters');
        } else {
          setError('An error occurred');
        }
      } finally {
        setIsLoading(false);
      }
    };

    fetchVoters();
  }, [isAuthenticated, user, router]);

  const filteredVoters = filter === 'all'
    ? voters
    : filter === 'verified'
      ? voters.filter((v) => v.verification_complete)
      : filter === 'pending'
        ? voters.filter((v) => v.registration_status === 'pending')
        : voters;

  const statusColor = (status: string) => {
    switch (status) {
      case 'approved':
        return 'bg-green-100 text-green-800';
      case 'pending':
        return 'bg-yellow-100 text-yellow-800';
      case 'rejected':
        return 'bg-red-100 text-red-800';
      default:
        return 'bg-gray-100 text-gray-800';
    }
  };

  return (
    <div className="min-h-screen bg-gray-50">
      <main className="max-w-6xl mx-auto px-4 py-8">
        <div className="mb-8">
          <h1 className="text-4xl font-bold text-primary mb-2">Voters Management</h1>
          <p className="text-gray-600">View and manage registered voters</p>
        </div>

        {error && (
          <div className="bg-destructive/10 border border-destructive text-destructive p-4 rounded-lg mb-6">
            {error}
          </div>
        )}

        {/* Filters */}
        <div className="bg-white rounded-lg shadow p-4 mb-6">
          <h3 className="font-semibold text-gray-900 mb-3">Filter</h3>
          <div className="flex gap-2 flex-wrap">
            {['all', 'verified', 'pending'].map((status) => (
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
          <p className="text-center text-gray-600 py-12">Loading voters...</p>
        ) : filteredVoters.length === 0 ? (
          <div className="bg-white rounded-lg shadow p-8 text-center">
            <p className="text-gray-600">No voters found</p>
          </div>
        ) : (
          <div className="bg-white rounded-lg shadow overflow-hidden">
            <table className="w-full">
              <thead className="bg-gray-100 border-b">
                <tr>
                  <th className="px-6 py-3 text-left text-sm font-semibold text-gray-900">Email</th>
                  <th className="px-6 py-3 text-left text-sm font-semibold text-gray-900">Mobile</th>
                  <th className="px-6 py-3 text-left text-sm font-semibold text-gray-900">Status</th>
                  <th className="px-6 py-3 text-left text-sm font-semibold text-gray-900">Verification</th>
                  <th className="px-6 py-3 text-left text-sm font-semibold text-gray-900">Registered</th>
                  <th className="px-6 py-3 text-left text-sm font-semibold text-gray-900">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {filteredVoters.map((voter) => (
                  <tr key={voter.id} className="hover:bg-gray-50">
                    <td className="px-6 py-4 text-sm font-medium text-gray-900">{voter.email}</td>
                    <td className="px-6 py-4 text-sm text-gray-600">{voter.mobile}</td>
                    <td className="px-6 py-4 text-sm">
                      <span className={`px-3 py-1 rounded-full text-xs font-semibold ${statusColor(voter.registration_status)}`}>
                        {voter.registration_status}
                      </span>
                    </td>
                    <td className="px-6 py-4 text-sm">
                      <span className={`px-3 py-1 rounded-full text-xs font-semibold ${
                        voter.verification_complete
                          ? 'bg-green-100 text-green-800'
                          : 'bg-orange-100 text-orange-800'
                      }`}>
                        {voter.verification_complete ? '✓ Complete' : '⏳ Pending'}
                      </span>
                    </td>
                    <td className="px-6 py-4 text-sm text-gray-600">
                      {new Date(voter.created_at).toLocaleDateString()}
                    </td>
                    <td className="px-6 py-4 text-sm">
                      {voter.registration_status === 'pending' && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={async () => {
                            try {
                              await apiRequest(`/admin/voters/${voter.id}/approve`, {
                                method: 'POST',
                              });
                              setVoters(voters.map((v) =>
                                v.id === voter.id
                                  ? { ...v, registration_status: 'approved' }
                                  : v
                              ));
                            } catch (err) {
                              console.error('Failed to approve voter', err);
                            }
                          }}
                        >
                          Approve
                        </Button>
                      )}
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
