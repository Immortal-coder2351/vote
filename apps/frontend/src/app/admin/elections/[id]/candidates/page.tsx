'use client';

import { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useAuthStore } from '@/store/auth.store';
import { apiRequest, ApiClientError } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

interface Candidate {
  id: string;
  name: string;
  party: string;
  symbol: string;
  photo_url: string | null;
  votes: number;
}

export default function CandidatePage() {
  const params = useParams();
  const electionId = params.id as string;
  const router = useRouter();
  const { isAuthenticated, user } = useAuthStore();

  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [formData, setFormData] = useState({ name: '', party: '', symbol: '' });
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (!isAuthenticated() || user?.role !== 'admin') {
      router.push('/');
      return;
    }

    const fetchCandidates = async () => {
      try {
        const data = await apiRequest<{ candidates: Candidate[] }>(
          `/admin/elections/${electionId}/candidates`,
          { method: 'GET' }
        );
        setCandidates(data.candidates);
      } catch (err) {
        if (err instanceof ApiClientError) {
          setError(err.message || 'Failed to load candidates');
        } else {
          setError('An error occurred');
        }
      } finally {
        setIsLoading(false);
      }
    };

    fetchCandidates();
  }, [isAuthenticated, user, electionId, router]);

  const handleAddCandidate = async () => {
    if (!formData.name || !formData.party || !formData.symbol) {
      setError('All fields are required');
      return;
    }

    setIsSubmitting(true);
    setError(null);

    try {
      const response = await apiRequest<{ id: string }>(
        `/admin/elections/${electionId}/candidates`,
        {
          method: 'POST',
          body: formData,
        }
      );

      setCandidates([
        ...candidates,
        {
          id: response.id,
          name: formData.name,
          party: formData.party,
          symbol: formData.symbol,
          photo_url: null,
          votes: 0,
        },
      ]);

      setFormData({ name: '', party: '', symbol: '' });
      setShowForm(false);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message || 'Failed to add candidate');
      } else {
        setError('An error occurred');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-gray-50">
      <main className="max-w-6xl mx-auto px-4 py-8">
        <div className="flex justify-between items-center mb-8">
          <div>
            <h1 className="text-4xl font-bold text-primary mb-2">Candidates</h1>
            <p className="text-gray-600">Manage candidates for this election</p>
          </div>
          <Button onClick={() => setShowForm(!showForm)}>
            {showForm ? 'Cancel' : '➕ Add Candidate'}
          </Button>
        </div>

        {error && (
          <div className="bg-destructive/10 border border-destructive text-destructive p-4 rounded-lg mb-6">
            {error}
          </div>
        )}

        {showForm && (
          <div className="bg-white rounded-lg shadow p-6 mb-6">
            <h2 className="text-xl font-bold text-gray-900 mb-4">Add New Candidate</h2>
            <div className="space-y-4">
              <div>
                <Label htmlFor="name">Candidate Name</Label>
                <Input
                  id="name"
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                  placeholder="Full name"
                  disabled={isSubmitting}
                />
              </div>
              <div>
                <Label htmlFor="party">Party Affiliation</Label>
                <Input
                  id="party"
                  value={formData.party}
                  onChange={(e) => setFormData({ ...formData, party: e.target.value })}
                  placeholder="Party name"
                  disabled={isSubmitting}
                />
              </div>
              <div>
                <Label htmlFor="symbol">Party Symbol</Label>
                <Input
                  id="symbol"
                  value={formData.symbol}
                  onChange={(e) => setFormData({ ...formData, symbol: e.target.value })}
                  placeholder="Symbol/Logo (emoji or text)"
                  disabled={isSubmitting}
                />
              </div>
              <Button onClick={handleAddCandidate} disabled={isSubmitting} className="w-full">
                {isSubmitting ? 'Adding...' : 'Add Candidate'}
              </Button>
            </div>
          </div>
        )}

        {isLoading ? (
          <p className="text-center text-gray-600 py-12">Loading candidates...</p>
        ) : candidates.length === 0 ? (
          <div className="bg-white rounded-lg shadow p-8 text-center">
            <p className="text-gray-600 mb-4">No candidates added yet</p>
            <Button onClick={() => setShowForm(true)}>Add First Candidate</Button>
          </div>
        ) : (
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {candidates.map((candidate) => (
              <div key={candidate.id} className="bg-white rounded-lg shadow p-6">
                <div className="text-4xl mb-3">{candidate.symbol}</div>
                <h3 className="text-xl font-bold text-gray-900">{candidate.name}</h3>
                <p className="text-gray-600 mb-4">{candidate.party}</p>
                <div className="bg-blue-50 p-3 rounded text-center">
                  <p className="text-sm text-gray-600">Votes</p>
                  <p className="text-2xl font-bold text-primary">{candidate.votes}</p>
                </div>
              </div>
            ))}
          </div>
        )}
      </main>
    </div>
  );
}
