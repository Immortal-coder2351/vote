'use client';

import { VoterIDVerificationForm } from '@/components/verification/VoterIDVerificationForm';
import { VerificationProgress } from '@/components/verification/VerificationProgress';

export default function VoterIDVerificationPage() {
  return (
    <div className="min-h-screen bg-gradient-to-br from-primary to-primary-dark flex items-center justify-center p-4">
      <div className="w-full max-w-md">
        <div className="bg-white rounded-lg shadow-lg p-8">
          <VerificationProgress step={4} />

          <div className="text-center mb-8">
            <h1 className="text-2xl font-bold text-primary mb-2">Voter ID Verification</h1>
            <p className="text-gray-600 text-sm">Step 4 of 4 - Complete your verification</p>
          </div>

          <VoterIDVerificationForm />
        </div>
      </div>
    </div>
  );
}
