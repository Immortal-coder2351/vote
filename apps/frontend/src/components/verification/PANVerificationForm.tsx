'use client';

import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { apiRequest, ApiClientError } from '@/lib/api';
import { PANSchema } from '@voting/shared';
import { useRouter } from 'next/navigation';

const panVerificationSchema = z.object({
  pan: PANSchema,
});

type PANVerificationData = z.infer<typeof panVerificationSchema>;

export function PANVerificationForm() {
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();

  const token = typeof window !== 'undefined' ? localStorage.getItem('voting_verification_token') : null;

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<PANVerificationData>({
    resolver: zodResolver(panVerificationSchema),
  });

  const onSubmit = async (data: PANVerificationData) => {
    setIsLoading(true);
    setError(null);

    try {
      await apiRequest<{
        verified: boolean;
        message: string;
      }>('/mock/auth/verify/pan', {
        method: 'POST',
        body: { pan: data.pan },
        requireAuth: true,
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });

      // Mark PAN as verified and move to Face verification
      localStorage.setItem('voting_pan_verified', 'true');
      router.push('/verify/face');
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message || 'PAN verification failed. Please check and try again.');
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
        <Label htmlFor="pan">PAN Number</Label>
        <Input
          {...register('pan')}
          id="pan"
          placeholder="AAAAA9999A"
          maxLength={10}
          className="uppercase"
          disabled={isLoading}
        />
        {errors.pan && <p className="text-sm text-destructive mt-1">{errors.pan.message}</p>}
      </div>

      <div className="bg-blue-50 border border-blue-200 text-blue-800 p-4 rounded-md text-sm">
        <p className="font-semibold mb-1">PAN Format:</p>
        <p>5 letters + 4 digits + 1 letter (e.g., ABCDE1234F)</p>
      </div>

      {error && (
        <div className="p-3 bg-destructive/10 border border-destructive text-destructive rounded-md text-sm">
          {error}
        </div>
      )}

      <Button type="submit" className="w-full" disabled={isLoading}>
        {isLoading ? 'Verifying...' : 'Verify PAN'}
      </Button>

      <Button
        type="button"
        variant="outline"
        className="w-full"
        onClick={() => router.push('/verify/aadhaar')}
      >
        Back
      </Button>
    </form>
  );
}
