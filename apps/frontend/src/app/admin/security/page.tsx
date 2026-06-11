'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAuthStore } from '@/store/auth.store';
import { apiRequest, ApiClientError } from '@/lib/api';
import { Button } from '@/components/ui/button';

interface SecurityFlags {
  suspicious_device_count: number;
  duplicate_vote_attempts: number;
  verification_failures_24h: number;
  otp_abuse_attempts: number;
  location_mismatch_votes: number;
}

export default function SecurityFlagsPage() {
  const { isAuthenticated, user } = useAuthStore();
  const router = useRouter();
  const [flags, setFlags] = useState<SecurityFlags | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [cached, setCached] = useState(false);

  useEffect(() => {
    if (!isAuthenticated() || user?.role !== 'admin') {
      router.push('/');
      return;
    }
    fetchFlags();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const fetchFlags = async () => {
    setIsLoading(true);
    setError(null);
    try {
      const data = await apiRequest<{ flags: SecurityFlags; cached: boolean }>(
        '/admin/security/flags',
        { method: 'GET' }
      );
      setFlags(data.flags);
      setCached(data.cached);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message || 'Failed to load security flags');
      } else {
        setError('An error occurred');
      }
    } finally {
      setIsLoading(false);
    }
  };

  const flagItems = flags
    ? [
        { label: 'Suspicious Devices', value: flags.suspicious_device_count, icon: '🚨', color: flags.suspicious_device_count > 0 ? 'text-red-600' : 'text-green-600' },
        { label: 'Duplicate Vote Attempts', value: flags.duplicate_vote_attempts, icon: '🗳️', color: flags.duplicate_vote_attempts > 0 ? 'text-red-600' : 'text-green-600' },
        { label: 'Verification Failures (24h)', value: flags.verification_failures_24h, icon: '⚠️', color: flags.verification_failures_24h > 10 ? 'text-red-600' : 'text-yellow-600' },
        { label: 'OTP Abuse Attempts', value: flags.otp_abuse_attempts, icon: '🔐', color: flags.otp_abuse_attempts > 0 ? 'text-red-600' : 'text-green-600' },
        { label: 'Location Mismatch Votes', value: flags.location_mismatch_votes, icon: '📍', color: flags.location_mismatch_votes > 0 ? 'text-red-600' : 'text-green-600' },
      ]
    : [];

  return (
    <div className="min-h-screen bg-gray-50">
      <main className="max-w-4xl mx-auto px-4 py-8">
        <div className="flex justify-between items-center mb-8">
          <div>
            <h1 className="text-4xl font-bold text-primary mb-2">Security Flags</h1>
            <p className="text-gray-600">Real-time fraud detection metrics</p>
          </div>
          <Button onClick={fetchFlags} disabled={isLoading} variant="outline">
            {isLoading ? 'Refreshing...' : '🔄 Refresh'}
          </Button>
        </div>

        {cached && (
          <div className="bg-blue-50 border border-blue-200 text-blue-800 p-3 rounded-lg mb-4 text-sm">
            Showing cached data (refreshes every 2 minutes)
          </div>
        )}

        {error && (
          <div className="bg-destructive/10 border border-destructive text-destructive p-4 rounded-lg mb-6">
            {error}
          </div>
        )}

        {isLoading ? (
          <p className="text-center text-gray-600 py-12">Loading security flags...</p>
        ) : flags ? (
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {flagItems.map((item) => (
              <div key={item.label} className="bg-white rounded-lg shadow p-6">
                <div className="flex items-center gap-3 mb-3">
                  <span className="text-2xl">{item.icon}</span>
                  <p className="text-sm font-medium text-gray-600">{item.label}</p>
                </div>
                <p className={`text-4xl font-bold ${item.color}`}>{item.value}</p>
              </div>
            ))}
          </div>
        ) : null}

        <div className="mt-8 bg-white rounded-lg shadow p-6">
          <h2 className="text-lg font-bold text-gray-900 mb-2">About Security Monitoring</h2>
          <p className="text-sm text-gray-600">
            This dashboard aggregates real-time security metrics from audit logs and device fingerprint records.
            Flagged devices are those where more than 3 votes have been cast from the same device fingerprint in one election.
            Data is cached for 2 minutes to reduce database load.
          </p>
        </div>
      </main>
    </div>
  );
}
