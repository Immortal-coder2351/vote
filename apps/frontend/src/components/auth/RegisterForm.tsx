'use client';

import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { apiRequest, ApiClientError } from '@/lib/api';
import { useRouter } from 'next/navigation';

const registerSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters'),
  email: z.string().trim().toLowerCase().email('Invalid email address'),
  mobile: z
    .string()
    .trim()
    .regex(/^[6-9]\d{9}$/, 'Mobile must be a valid 10-digit Indian mobile number'),
  date_of_birth: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date of birth must be in YYYY-MM-DD format (YYYY-MM-DD)'),
});

type RegisterFormData = z.infer<typeof registerSchema>;

export function RegisterForm() {
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<RegisterFormData>({
    resolver: zodResolver(registerSchema),
  });

  const onSubmit = async (data: RegisterFormData) => {
    setIsLoading(true);
    setError(null);

    try {
      const response = await apiRequest<{
        voter_id: string;
        verification_token: string;
        message: string;
      }>('/mock/auth/register', {
        method: 'POST',
        body: data,
        requireAuth: false,
      });

      // Store the verification token temporarily (not full auth yet)
      localStorage.setItem('voting_verification_token', response.verification_token);
      localStorage.setItem('voting_voter_id', response.voter_id);

      // Redirect to verification flow
      router.push('/verify/aadhaar');
    } catch (err) {
      if (err instanceof ApiClientError) {
        // Map known error codes to friendly messages
        if (err.code === 'DUPLICATE_EMAIL') {
          setError('An account with this email already exists.');
        } else if (err.code === 'DUPLICATE_MOBILE') {
          setError('An account with this mobile number already exists.');
        } else {
          setError(err.message || 'Registration failed. Please try again.');
        }
      } else if (err instanceof TypeError && (err.message.includes('fetch') || err.message.includes('network'))) {
        setError('Cannot connect to the server. Please make sure the backend is running.');
      } else {
        setError(err instanceof Error ? err.message : 'An unexpected error occurred. Please try again.');
      }
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
      <div>
        <Label htmlFor="name">Full Name</Label>
        <Input
          {...register('name')}
          id="name"
          placeholder="Enter your full name"
          disabled={isLoading}
        />
        {errors.name && <p className="text-sm text-destructive mt-1">{errors.name.message}</p>}
      </div>

      <div>
        <Label htmlFor="email">Email Address</Label>
        <Input
          {...register('email')}
          id="email"
          type="email"
          placeholder="your.email@example.com"
          disabled={isLoading}
        />
        {errors.email && <p className="text-sm text-destructive mt-1">{errors.email.message}</p>}
      </div>

      <div>
        <Label htmlFor="mobile">Mobile Number</Label>
        <Input
          {...register('mobile')}
          id="mobile"
          placeholder="10-digit mobile number (starts with 6-9)"
          disabled={isLoading}
        />
        {errors.mobile && <p className="text-sm text-destructive mt-1">{errors.mobile.message}</p>}
      </div>

      <div>
        <Label htmlFor="date_of_birth">Date of Birth</Label>
        <Input
          {...register('date_of_birth')}
          id="date_of_birth"
          type="date"
          disabled={isLoading}
        />
        {errors.date_of_birth && (
          <p className="text-sm text-destructive mt-1">{errors.date_of_birth.message}</p>
        )}
      </div>

      {error && (
        <div className="p-3 bg-destructive/10 border border-destructive text-destructive rounded-md text-sm">
          {error}
        </div>
      )}

      <Button type="submit" className="w-full" disabled={isLoading}>
        {isLoading ? 'Registering...' : 'Register'}
      </Button>
    </form>
  );
}
