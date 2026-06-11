'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAuthStore } from '@/store/auth.store';
import { apiRequest, ApiClientError } from '@/lib/api';
import { Button } from '@/components/ui/button';

interface VoterProfile {
  id: string;
  name: string;
  email: string;
  mobile: string;
  date_of_birth: string;
  registration_status: string;
  aadhaar_verified: boolean;
  pan_verified: boolean;
  face_verified: boolean;
  voter_id_verified: boolean;
  state: string | null;
  district: string | null;
}

export default function ProfilePage() {
  const router = useRouter();
  const { isAuthenticated, clearAuth } = useAuthStore();

  const [profile, setProfile] = useState<VoterProfile | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isExporting, setIsExporting] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);

  useEffect(() => {
    if (!isAuthenticated()) {
      router.push('/');
      return;
    }

    fetchProfile();
  }, [isAuthenticated, router]);

  const fetchProfile = async () => {
    try {
      const data = await apiRequest<VoterProfile>('/voter/profile', {
        method: 'GET',
      });
      setProfile(data);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message || 'Failed to load profile');
      } else {
        setError('An error occurred');
      }
    } finally {
      setIsLoading(false);
    }
  };

  const handleExportData = async () => {
    setIsExporting(true);
    try {
      const response = await apiRequest<{ download_url: string }>('/voter/data-export', {
        method: 'POST',
      });
      // Trigger download
      const link = document.createElement('a');
      link.href = response.download_url;
      link.download = `voter-data-${profile?.id}.zip`;
      link.click();
    } catch (err) {
      setError('Failed to export data');
    } finally {
      setIsExporting(false);
    }
  };

  const handleDeleteAccount = async () => {
    if (!showDeleteConfirm) {
      setShowDeleteConfirm(true);
      return;
    }

    setIsDeleting(true);
    try {
      await apiRequest('/voter/delete-request', {
        method: 'POST',
      });

      // Log out and redirect
      clearAuth();
      router.push('/');
    } catch (err) {
      setError('Failed to delete account');
      setIsDeleting(false);
      setShowDeleteConfirm(false);
    }
  };

  if (isLoading) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <p className="text-gray-600">Loading profile...</p>
      </div>
    );
  }

  if (!profile) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="bg-white p-8 rounded-lg shadow text-center">
          <p className="text-destructive">{error || 'Profile not found'}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <main className="max-w-2xl mx-auto px-4 py-8">
        <h1 className="text-4xl font-bold text-primary mb-8">Your Profile</h1>

        {error && (
          <div className="bg-destructive/10 border border-destructive text-destructive p-4 rounded-lg mb-6">
            {error}
          </div>
        )}

        {/* Profile Information */}
        <div className="bg-white rounded-lg shadow p-6 mb-6">
          <h2 className="text-2xl font-bold text-gray-900 mb-6">Personal Information</h2>
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div>
                <p className="text-sm text-gray-600">Name</p>
                <p className="text-lg font-semibold text-gray-900">{profile.name}</p>
              </div>
              <div>
                <p className="text-sm text-gray-600">Email</p>
                <p className="text-lg font-semibold text-gray-900">{profile.email}</p>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <p className="text-sm text-gray-600">Mobile</p>
                <p className="text-lg font-semibold text-gray-900">{profile.mobile}</p>
              </div>
              <div>
                <p className="text-sm text-gray-600">Date of Birth</p>
                <p className="text-lg font-semibold text-gray-900">
                  {new Date(profile.date_of_birth).toLocaleDateString()}
                </p>
              </div>
            </div>
            {profile.state && (
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <p className="text-sm text-gray-600">State</p>
                  <p className="text-lg font-semibold text-gray-900">{profile.state}</p>
                </div>
                {profile.district && (
                  <div>
                    <p className="text-sm text-gray-600">District</p>
                    <p className="text-lg font-semibold text-gray-900">{profile.district}</p>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Verification Status */}
        <div className="bg-white rounded-lg shadow p-6 mb-6">
          <h2 className="text-2xl font-bold text-gray-900 mb-6">Verification Status</h2>
          <div className="grid grid-cols-2 gap-4">
            <div className={`p-4 rounded-lg ${profile.aadhaar_verified ? 'bg-green-50' : 'bg-gray-50'}`}>
              <p className="text-sm font-medium text-gray-700">Aadhaar</p>
              <p className={`text-lg font-bold ${profile.aadhaar_verified ? 'text-green-600' : 'text-gray-600'}`}>
                {profile.aadhaar_verified ? '✓ Verified' : '⏳ Pending'}
              </p>
            </div>
            <div className={`p-4 rounded-lg ${profile.pan_verified ? 'bg-green-50' : 'bg-gray-50'}`}>
              <p className="text-sm font-medium text-gray-700">PAN</p>
              <p className={`text-lg font-bold ${profile.pan_verified ? 'text-green-600' : 'text-gray-600'}`}>
                {profile.pan_verified ? '✓ Verified' : '⏳ Pending'}
              </p>
            </div>
            <div className={`p-4 rounded-lg ${profile.face_verified ? 'bg-green-50' : 'bg-gray-50'}`}>
              <p className="text-sm font-medium text-gray-700">Face</p>
              <p className={`text-lg font-bold ${profile.face_verified ? 'text-green-600' : 'text-gray-600'}`}>
                {profile.face_verified ? '✓ Verified' : '⏳ Pending'}
              </p>
            </div>
            <div className={`p-4 rounded-lg ${profile.voter_id_verified ? 'bg-green-50' : 'bg-gray-50'}`}>
              <p className="text-sm font-medium text-gray-700">Voter ID</p>
              <p className={`text-lg font-bold ${profile.voter_id_verified ? 'text-green-600' : 'text-gray-600'}`}>
                {profile.voter_id_verified ? '✓ Verified' : '⏳ Pending'}
              </p>
            </div>
          </div>
        </div>

        {/* Data Management */}
        <div className="bg-white rounded-lg shadow p-6 mb-6">
          <h2 className="text-2xl font-bold text-gray-900 mb-4">Data Management</h2>
          <p className="text-gray-600 mb-6">
            You can download a copy of your data or request account deletion. Data exports are
            sent within 48 hours.
          </p>
          <Button onClick={handleExportData} disabled={isExporting} className="w-full mb-3">
            {isExporting ? '📥 Exporting...' : '📥 Download My Data'}
          </Button>
        </div>

        {/* Danger Zone */}
        <div className="bg-red-50 border-2 border-red-200 rounded-lg p-6">
          <h2 className="text-2xl font-bold text-red-900 mb-4">Danger Zone</h2>
          <p className="text-red-800 mb-4">
            {showDeleteConfirm
              ? 'This action cannot be undone. Your personal information will be deleted, but your voting record will be retained for election integrity.'
              : 'Permanently delete your account and personal information.'}
          </p>
          <Button
            onClick={handleDeleteAccount}
            disabled={isDeleting}
            className={`w-full ${showDeleteConfirm ? 'bg-red-600 hover:bg-red-700' : 'bg-red-500 hover:bg-red-600'}`}
          >
            {isDeleting
              ? '⏳ Deleting...'
              : showDeleteConfirm
                ? '🗑️ Confirm Delete Account'
                : '🗑️ Delete My Account'}
          </Button>
          {showDeleteConfirm && (
            <Button
              onClick={() => setShowDeleteConfirm(false)}
              variant="outline"
              className="w-full mt-2"
            >
              Cancel
            </Button>
          )}
        </div>
      </main>
    </div>
  );
}
