'use client';

import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { apiRequest, ApiClientError } from '@/lib/api';
import { AadhaarSchema } from '@voting/shared';
import { useRouter } from 'next/navigation';

const aadhaarInitiateSchema = z.object({
  aadhaar: AadhaarSchema,
});

const aadhaarConfirmSchema = z.object({
  otp: z.string().regex(/^\d{6}$/, 'OTP must be exactly 6 digits'),
});

type AadhaarInitiateData = z.infer<typeof aadhaarInitiateSchema>;
type AadhaarConfirmData = z.infer<typeof aadhaarConfirmSchema>;

export function AadhaarVerificationForm() {
  const [step, setStep] = useState<'initiate' | 'confirm'>('initiate');
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [otpSessionId, setOtpSessionId] = useState<string | null>(null);
  const [demoOtp, setDemoOtp] = useState<string | null>(null);
  const [attemptsLeft, setAttemptsLeft] = useState(5);
  const router = useRouter();

  const token = typeof window !== 'undefined' ? localStorage.getItem('voting_verification_token') : null;

  const initiateForm = useForm<AadhaarInitiateData>({
    resolver: zodResolver(aadhaarInitiateSchema),
  });

  const confirmForm = useForm<AadhaarConfirmData>({
    resolver: zodResolver(aadhaarConfirmSchema),
  });

  const onInitiate = async (data: AadhaarInitiateData) => {
    setIsLoading(true);
    setError(null);

    try {
      const response = await apiRequest<{
        message: string;
        maskedAadhaar?: string;
        mock_otp?: string;
        otp_session_id?: string;
      }>('/mock/auth/verify/aadhaar/initiate', {
        method: 'POST',
        body: { aadhaar: data.aadhaar },
        requireAuth: true,
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });

      setOtpSessionId(response.otp_session_id || 'generated');
      setDemoOtp(response.mock_otp || null);
      setAttemptsLeft(5);
      setStep('confirm');
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message || 'Failed to initiate OTP. Please try again.');
        if (err.retryAfter) {
          setError(`${err.message}. Please try again in ${err.retryAfter} seconds.`);
        }
      } else {
        setError('An unexpected error occurred');
      }
    } finally {
      setIsLoading(false);
    }
  };

  const onConfirm = async (data: AadhaarConfirmData) => {
    if (!otpSessionId) return;

    setIsLoading(true);
    setError(null);

    try {
      await apiRequest<{
        verified: boolean;
        success?: boolean;
        message?: string;
      }>('/mock/auth/verify/aadhaar/confirm', {
        method: 'POST',
        body: {
          otp: data.otp,
          otp_session_id: otpSessionId,
        },
        requireAuth: true,
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });

      // Mark Aadhaar as verified and move to PAN verification
      localStorage.setItem('voting_aadhaar_verified', 'true');
      router.push('/verify/pan');
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message || 'OTP verification failed. Please try again.');
        const attemptsRemaining = err.data['attempts_remaining'];
        if (typeof attemptsRemaining === 'number') {
          setAttemptsLeft(attemptsRemaining);
        }
        if (err.code === 'OTP_LOCKOUT' || err.code === 'OTP_MAX_ATTEMPTS') {
          setAttemptsLeft(0);
        }
      } else {
        setError('An unexpected error occurred');
      }
    } finally {
      setIsLoading(false);
    }
  };

  if (step === 'initiate') {
    return (
      <form onSubmit={initiateForm.handleSubmit(onInitiate)} className="space-y-4">
        <div>
          <Label htmlFor="aadhaar">Aadhaar Number</Label>
          <Input
            {...initiateForm.register('aadhaar')}
            id="aadhaar"
            placeholder="12-digit Aadhaar number"
            maxLength={12}
            disabled={isLoading}
          />
          {initiateForm.formState.errors.aadhaar && (
            <p className="text-sm text-destructive mt-1">
              {initiateForm.formState.errors.aadhaar.message}
            </p>
          )}
        </div>

        {error && (
          <div className="p-3 bg-destructive/10 border border-destructive text-destructive rounded-md text-sm">
            {error}
          </div>
        )}

        <Button type="submit" className="w-full" disabled={isLoading}>
          {isLoading ? 'Sending OTP...' : 'Send OTP'}
        </Button>
      </form>
    );
  }

  return (
    <form onSubmit={confirmForm.handleSubmit(onConfirm)} className="space-y-4">
      <div className="bg-blue-50 border border-blue-200 text-blue-800 p-4 rounded-md text-sm">
        OTP has been sent to your registered mobile number
      </div>

      {demoOtp && (
        <div className="bg-green-50 border border-green-200 text-green-800 p-4 rounded-md text-sm">
          <p className="font-semibold mb-1">🔧 DEMO MODE</p>
          <p>Use this demo OTP: <span className="font-mono font-bold text-lg">{demoOtp}</span></p>
        </div>
      )}

      <div>
        <Label htmlFor="otp">Enter 6-Digit OTP</Label>
        <Input
          {...confirmForm.register('otp')}
          id="otp"
          placeholder="000000"
          maxLength={6}
          disabled={isLoading || attemptsLeft === 0}
        />
        {confirmForm.formState.errors.otp && (
          <p className="text-sm text-destructive mt-1">{confirmForm.formState.errors.otp.message}</p>
        )}
        {attemptsLeft > 0 && (
          <p className="text-sm text-gray-600 mt-1">Attempts remaining: {attemptsLeft}</p>
        )}
      </div>

      {error && (
        <div className="p-3 bg-destructive/10 border border-destructive text-destructive rounded-md text-sm">
          {error}
        </div>
      )}

      {attemptsLeft === 0 && (
        <div className="p-3 bg-destructive/10 border border-destructive text-destructive rounded-md text-sm">
          Maximum OTP attempts exceeded. Please try again later.
        </div>
      )}

      <Button type="submit" className="w-full" disabled={isLoading || attemptsLeft === 0}>
        {isLoading ? 'Verifying...' : 'Verify OTP'}
      </Button>

      <Button
        type="button"
        variant="outline"
        className="w-full"
        onClick={() => {
          setStep('initiate');
          setOtpSessionId(null);
          setDemoOtp(null);
        }}
      >
        Back
      </Button>
    </form>
  );
}
