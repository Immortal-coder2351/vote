'use client';

import { AadhaarVerificationForm } from '@/components/verification/AadhaarVerificationForm';
import { VerificationProgress } from '@/components/verification/VerificationProgress';

export default function AadhaarVerificationPage() {
  return (
    <div className="min-h-screen bg-gradient-to-br from-primary to-primary-dark flex items-center justify-center p-4">
      <div className="w-full max-w-md">
        <div className="bg-white rounded-lg shadow-lg p-8">
          <VerificationProgress step={1} />

          <div className="text-center mb-8">
            <h1 className="text-2xl font-bold text-primary mb-2">Aadhaar Verification</h1>
            <p className="text-gray-600 text-sm">Step 1 of 4 - Verify using your Aadhaar number</p>
          </div>

          <AadhaarVerificationForm />
        </div>
      </div>
    </div>
  );
}
