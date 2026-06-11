'use client';

import { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useAuthStore } from '@/store/auth.store';
import { apiRequest, ApiClientError } from '@/lib/api';
import { Button } from '@/components/ui/button';

interface Analytics {
  vote_distribution: Array<{ candidate: string; votes: number; percentage: number }>;
  turnout_by_location: Array<{ location: string; voters: number; voted: number }>;
  voting_timeline: Array<{ hour: string; votes: number }>;
  total_votes: number;
  unique_voters: number;
  turnout_percentage: number;
}

export default function AnalyticsPage() {
  const params = useParams();
  const electionId = params.id as string;
  const router = useRouter();
  const { isAuthenticated, user } = useAuthStore();

  const [analytics, setAnalytics] = useState<Analytics | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isExporting, setIsExporting] = useState(false);

  useEffect(() => {
    if (!isAuthenticated() || user?.role !== 'admin') {
      router.push('/');
      return;
    }

    const fetchAnalytics = async () => {
      try {
        const data = await apiRequest<Analytics>(
          `/admin/results/${electionId}/analytics`,
          { method: 'GET' }
        );
        setAnalytics(data);
      } catch (err) {
        if (err instanceof ApiClientError) {
          setError(err.message || 'Failed to load analytics');
        } else {
          setError('An error occurred');
        }
      } finally {
        setIsLoading(false);
      }
    };

    fetchAnalytics();
  }, [isAuthenticated, user, electionId, router]);

  const handleExportPDF = async () => {
    setIsExporting(true);
    try {
      const response = await apiRequest<{ download_url: string }>(
        `/admin/results/${electionId}/analytics/export`,
        { method: 'GET' }
      );
      // Trigger download
      const link = document.createElement('a');
      link.href = response.download_url;
      link.download = `election-analytics-${electionId}.pdf`;
      link.click();
    } catch (err) {
      setError('Failed to export PDF');
    } finally {
      setIsExporting(false);
    }
  };

  if (isLoading) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <p className="text-gray-600">Loading analytics...</p>
      </div>
    );
  }

  if (!analytics) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="bg-white p-8 rounded-lg shadow text-center">
          <p className="text-destructive">{error || 'Analytics not available'}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <main className="max-w-6xl mx-auto px-4 py-8">
        <div className="flex justify-between items-center mb-8">
          <h1 className="text-4xl font-bold text-primary">Election Analytics</h1>
          <Button onClick={handleExportPDF} disabled={isExporting}>
            {isExporting ? '📥 Exporting...' : '📥 Export PDF'}
          </Button>
        </div>

        {error && (
          <div className="bg-destructive/10 border border-destructive text-destructive p-4 rounded-lg mb-6">
            {error}
          </div>
        )}

        {/* Key Metrics */}
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-6">
          <div className="bg-white rounded-lg shadow p-6">
            <p className="text-sm text-gray-600 mb-2">Total Votes</p>
            <p className="text-3xl font-bold text-primary">{analytics.total_votes}</p>
          </div>
          <div className="bg-white rounded-lg shadow p-6">
            <p className="text-sm text-gray-600 mb-2">Unique Voters</p>
            <p className="text-3xl font-bold text-primary">{analytics.unique_voters}</p>
          </div>
          <div className="bg-white rounded-lg shadow p-6">
            <p className="text-sm text-gray-600 mb-2">Turnout Rate</p>
            <p className="text-3xl font-bold text-success">{analytics.turnout_percentage}%</p>
          </div>
          <div className="bg-white rounded-lg shadow p-6">
            <p className="text-sm text-gray-600 mb-2">Avg per Candidate</p>
            <p className="text-3xl font-bold text-primary">
              {Math.round(analytics.total_votes / analytics.vote_distribution.length)}
            </p>
          </div>
        </div>

        {/* Vote Distribution */}
        <div className="bg-white rounded-lg shadow p-6 mb-6">
          <h2 className="text-2xl font-bold text-gray-900 mb-4">Vote Distribution</h2>
          <div className="space-y-4">
            {analytics.vote_distribution.map((dist, idx) => (
              <div key={idx} className="space-y-2">
                <div className="flex justify-between items-center">
                  <span className="font-semibold text-gray-900">{dist.candidate}</span>
                  <span className="text-sm text-gray-600">
                    {dist.votes} votes ({dist.percentage}%)
                  </span>
                </div>
                <div className="w-full bg-gray-200 rounded-full h-3 overflow-hidden">
                  <div
                    className="bg-primary h-full transition-all duration-500"
                    style={{ width: `${dist.percentage}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Turnout by Location */}
        <div className="bg-white rounded-lg shadow p-6 mb-6">
          <h2 className="text-2xl font-bold text-gray-900 mb-4">Turnout by Location</h2>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="bg-gray-100 border-b">
                  <th className="px-4 py-3 text-left font-semibold text-gray-900">Location</th>
                  <th className="px-4 py-3 text-left font-semibold text-gray-900">Registered</th>
                  <th className="px-4 py-3 text-left font-semibold text-gray-900">Voted</th>
                  <th className="px-4 py-3 text-left font-semibold text-gray-900">Turnout</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {analytics.turnout_by_location.map((loc, idx) => {
                  const turnout = Math.round((loc.voted / loc.voters) * 100);
                  return (
                    <tr key={idx} className="hover:bg-gray-50">
                      <td className="px-4 py-3 text-gray-900">{loc.location}</td>
                      <td className="px-4 py-3 text-gray-600">{loc.voters}</td>
                      <td className="px-4 py-3 font-semibold text-gray-900">{loc.voted}</td>
                      <td className="px-4 py-3">
                        <span className="px-3 py-1 bg-blue-100 text-blue-800 rounded-full text-sm font-semibold">
                          {turnout}%
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* Voting Timeline */}
        <div className="bg-white rounded-lg shadow p-6">
          <h2 className="text-2xl font-bold text-gray-900 mb-4">Voting Timeline</h2>
          <div className="space-y-3">
            {analytics.voting_timeline.map((time, idx) => {
              const maxVotes = Math.max(...analytics.voting_timeline.map((t) => t.votes));
              const barWidth = (time.votes / maxVotes) * 100;
              return (
                <div key={idx} className="space-y-1">
                  <div className="flex justify-between text-sm">
                    <span className="font-medium text-gray-900">{time.hour}</span>
                    <span className="text-gray-600">{time.votes} votes</span>
                  </div>
                  <div className="w-full bg-gray-200 rounded h-2 overflow-hidden">
                    <div
                      className="bg-success h-full transition-all"
                      style={{ width: `${barWidth}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </main>
    </div>
  );
}
