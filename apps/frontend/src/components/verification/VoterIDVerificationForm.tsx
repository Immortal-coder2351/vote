'use client';

import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { apiRequest, ApiClientError } from '@/lib/api';
import { VoterIDSchema } from '@voting/shared';
import { useRouter } from 'next/navigation';
import { useAuthStore } from '@/store/auth.store';

const voterIdVerificationSchema = z.object({
  voter_id: VoterIDSchema,
});

type VoterIDVerificationData = z.infer<typeof voterIdVerificationSchema>;

function decodeJwtPayload(token: string) {
  const payload = token.split('.')[1];
  if (!payload) {
    throw new Error('Invalid auth token');
  }

  const base64 = payload.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
  return JSON.parse(window.atob(padded)) as {
    sub: string;
    role: 'voter' | 'admin';
    exp: number;
    verification_complete?: boolean;
  };
}

export function VoterIDVerificationForm() {
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  const { setAuth } = useAuthStore();

  const token = typeof window !== 'undefined' ? localStorage.getItem('voting_verification_token') : null;

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<VoterIDVerificationData>({
    resolver: zodResolver(voterIdVerificationSchema),
  });

  const onSubmit = async (data: VoterIDVerificationData) => {
    setIsLoading(true);
    setError(null);

    try {
      const response = await apiRequest<{
        verified: boolean;
        registrationStatus: string;
        next_step: null;
        token?: string;
        voter_id?: string;
      }>('/mock/auth/verify/voter-id', {
        method: 'POST',
        body: { voter_id: data.voter_id },
        requireAuth: true,
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });

      if (response.verified && response.registrationStatus === 'approved') {
        if (response.token) {
          const user = decodeJwtPayload(response.token);
          setAuth(response.token, {
            sub: user.sub,
            role: user.role,
            exp: user.exp,
            verificationComplete: user.verification_complete ?? true,
          });
          localStorage.removeItem('voting_verification_token');
        }

        localStorage.setItem('voting_voter_id_verified', 'true');
        if (response.voter_id) {
          localStorage.setItem('voting_voter_id', response.voter_id);
        }

        // All verifications complete - redirect to dashboard
        router.push('/dashboard');
      }
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message || 'Voter ID verification failed. Please check and try again.');
      } else {
        setError('An unexpected error occurred');
      }
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
      <div>
        <Label htmlFor="voter_id">Voter ID (EPIC)</Label>
        <Input
          {...register('voter_id')}
          id="voter_id"
          placeholder="ABC1234567"
          maxLength={10}
          className="uppercase"
          disabled={isLoading}
        />
        {errors.voter_id && (
          <p className="text-sm text-destructive mt-1">{errors.voter_id.message}</p>
        )}
      </div>

      <div className="bg-blue-50 border border-blue-200 text-blue-800 p-4 rounded-md text-sm">
        <p className="font-semibold mb-1">Voter ID Format:</p>
        <p>3 letters + 7 digits (e.g., ABC1234567)</p>
      </div>

      {error && (
        <div className="p-3 bg-destructive/10 border border-destructive text-destructive rounded-md text-sm">
          {error}
        </div>
      )}

      <div className="bg-green-50 border border-green-200 text-green-800 p-4 rounded-md text-sm">
        <p className="font-semibold mb-1">✓ Verification Complete</p>
        <p>Complete all 4 steps to unlock voting access</p>
      </div>

      <Button type="submit" className="w-full" disabled={isLoading}>
        {isLoading ? 'Finalizing...' : 'Complete Verification'}
      </Button>

      <Button
        type="button"
        variant="outline"
        className="w-full"
        onClick={() => router.push('/verify/face')}
      >
        Back
      </Button>
    </form>
  );
}
