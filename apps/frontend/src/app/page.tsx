'use client';

import Link from 'next/link';
import { useAuthStore } from '@/store/auth.store';

export default function HomePage() {
  const { isAuthenticated, user } = useAuthStore();

  if (isAuthenticated() && user) {
    return (
      <main className="flex min-h-screen flex-col items-center justify-center bg-gradient-to-br from-primary to-primary-dark text-white p-4">
        <div className="text-center max-w-md">
          <h1 className="text-4xl font-bold mb-4">Welcome, Voter</h1>
          <p className="text-lg text-primary-100 mb-8">You are verified and ready to vote</p>
          <Link
            href="/elections"
            className="inline-block px-8 py-3 bg-success hover:bg-success/90 text-white rounded-lg font-semibold transition-colors"
          >
            View Elections
          </Link>
        </div>
      </main>
    );
  }

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-gradient-to-br from-primary to-primary-dark text-white p-4">
      <div className="text-center max-w-2xl">
        <h1 className="text-5xl font-bold mb-4">Online Voting System</h1>
        <p className="text-2xl text-primary-100 mb-12">Secure • Transparent • Democratic</p>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mb-12">
          <div className="bg-white/10 backdrop-blur p-6 rounded-lg">
            <p className="text-3xl mb-2">🔒</p>
            <p className="font-semibold">Secure & Encrypted</p>
            <p className="text-sm text-primary-100 mt-2">Government-grade security for your votes</p>
          </div>
          <div className="bg-white/10 backdrop-blur p-6 rounded-lg">
            <p className="text-3xl mb-2">🆔</p>
            <p className="font-semibold">Verified Identity</p>
            <p className="text-sm text-primary-100 mt-2">Aadhaar & face verification required</p>
          </div>
          <div className="bg-white/10 backdrop-blur p-6 rounded-lg">
            <p className="text-3xl mb-2">✓</p>
            <p className="font-semibold">Anonymous Voting</p>
            <p className="text-sm text-primary-100 mt-2">Your vote remains completely private</p>
          </div>
        </div>

        <div className="space-y-4">
          <Link
            href="/register"
            className="block px-8 py-3 bg-success hover:bg-success/90 text-white rounded-lg font-semibold transition-colors"
          >
            New Voter? Register Now
          </Link>
          <Link
            href="/verify/aadhaar"
            className="block px-8 py-3 bg-secondary hover:bg-secondary/90 text-white rounded-lg font-semibold transition-colors"
          >
            Already Registered? Continue Verification
          </Link>
        </div>
      </div>
    </main>
  );
}
