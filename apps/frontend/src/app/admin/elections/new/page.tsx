'use client';

import { useRouter } from 'next/navigation';
import { useAuthStore } from '@/store/auth.store';
import { useEffect } from 'react';
import { CreateElectionForm } from '@/components/admin/CreateElectionForm';

export default function CreateElectionPage() {
  const { isAuthenticated, user } = useAuthStore();
  const router = useRouter();

  useEffect(() => {
    if (!isAuthenticated() || user?.role !== 'admin') {
      router.push('/');
    }
  }, [isAuthenticated, user, router]);

  return (
    <div className="min-h-screen bg-gray-50">
      <main className="max-w-2xl mx-auto px-4 py-8">
        <div className="mb-8">
          <h1 className="text-3xl font-bold text-primary mb-2">Create New Election</h1>
          <p className="text-gray-600">Set up a new election and add candidates</p>
        </div>

        <div className="bg-white rounded-lg shadow p-8">
          <CreateElectionForm />
        </div>
      </main>
    </div>
  );
}
