'use client';

import Link from 'next/link';
import { RegisterForm } from '@/components/auth/RegisterForm';

export default function RegisterPage() {
  return (
    <div className="min-h-screen bg-gradient-to-br from-primary to-primary-dark flex items-center justify-center p-4">
      <div className="w-full max-w-md">
        <div className="bg-white rounded-lg shadow-lg p-8">
          <div className="text-center mb-8">
            <h1 className="text-3xl font-bold text-primary mb-2">Voter Registration</h1>
            <p className="text-gray-600">Create your voting account securely</p>
          </div>

          <RegisterForm />

          <div className="mt-6 text-center text-sm text-gray-600">
            Already registered?{' '}
            <Link href="/" className="text-primary hover:underline font-semibold">
              Proceed to verification
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
