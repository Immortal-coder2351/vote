'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAuthStore } from '@/store/auth.store';
import { apiRequest, ApiClientError } from '@/lib/api';
import { Button } from '@/components/ui/button';
import Link from 'next/link';

interface AdminStats {
  total_elections: number;
  active_elections: number;
  completed_elections: number;
  total_voters: number;
  verified_voters: number;
  total_votes_cast: number;
  pending_verifications: number;
}

export default function AdminDashboardPage() {
  const { isAuthenticated, user } = useAuthStore();
  const router = useRouter();
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isAuthenticated() || user?.role !== 'admin') {
      router.push('/');
      return;
    }

    const fetchStats = async () => {
      try {
        const data = await apiRequest<AdminStats>('/admin/dashboard/stats', {
          method: 'GET',
        });
        setStats(data);
      } catch (err) {
        if (err instanceof ApiClientError) {
          setError(err.message || 'Failed to load statistics');
        } else {
          setError('An error occurred');
        }
      } finally {
        setIsLoading(false);
      }
    };

    fetchStats();
  }, [isAuthenticated, user, router]);

  return (
    <div className="min-h-screen bg-gray-50">
      <main className="max-w-6xl mx-auto px-4 py-8">
        <div className="mb-8">
          <h1 className="text-4xl font-bold text-primary mb-2">Admin Dashboard</h1>
          <p className="text-gray-600">Election management and monitoring</p>
        </div>

        {error && (
          <div className="bg-destructive/10 border border-destructive text-destructive p-4 rounded-lg mb-6">
            {error}
          </div>
        )}

        {isLoading ? (
          <p className="text-center text-gray-600 py-12">Loading statistics...</p>
        ) : stats ? (
          <>
            {/* Statistics Grid */}
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
              <div className="bg-white rounded-lg shadow p-6">
                <p className="text-sm text-gray-600 mb-2">Total Elections</p>
                <p className="text-3xl font-bold text-primary">{stats.total_elections}</p>
                <p className="text-xs text-gray-500 mt-2">
                  {stats.active_elections} active, {stats.completed_elections} completed
                </p>
              </div>

              <div className="bg-white rounded-lg shadow p-6">
                <p className="text-sm text-gray-600 mb-2">Total Voters</p>
                <p className="text-3xl font-bold text-primary">{stats.total_voters}</p>
                <p className="text-xs text-gray-500 mt-2">{stats.verified_voters} verified</p>
              </div>

              <div className="bg-white rounded-lg shadow p-6">
                <p className="text-sm text-gray-600 mb-2">Votes Cast</p>
                <p className="text-3xl font-bold text-success">{stats.total_votes_cast}</p>
                <p className="text-xs text-gray-500 mt-2">Across all elections</p>
              </div>

              <div className="bg-white rounded-lg shadow p-6">
                <p className="text-sm text-gray-600 mb-2">Pending Verifications</p>
                <p className="text-3xl font-bold text-yellow-600">{stats.pending_verifications}</p>
                <p className="text-xs text-gray-500 mt-2">Awaiting approval</p>
              </div>
            </div>

            {/* Quick Actions */}
            <div className="bg-white rounded-lg shadow p-6">
              <h2 className="text-xl font-bold text-gray-900 mb-4">Quick Actions</h2>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                <Button asChild className="w-full">
                  <Link href="/admin/elections/new">➕ Create Election</Link>
                </Button>
                <Button asChild variant="outline" className="w-full">
                  <Link href="/admin/elections">📋 Manage Elections</Link>
                </Button>
                <Button asChild variant="outline" className="w-full">
                  <Link href="/admin/voters">👥 View Voters</Link>
                </Button>
                <Button asChild variant="outline" className="w-full">
                  <Link href="/admin/results">📊 View Results</Link>
                </Button>
              </div>
            </div>
          </>
        ) : null}
      </main>
    </div>
  );
}
