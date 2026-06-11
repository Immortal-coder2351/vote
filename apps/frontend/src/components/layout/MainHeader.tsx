'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAuthStore } from '@/store/auth.store';
import { Button } from '@/components/ui/button';

export function MainHeader() {
  const { isAuthenticated, user, clearAuth } = useAuthStore();
  const router = useRouter();

  const handleLogout = () => {
    clearAuth();
    router.push('/');
  };

  return (
    <header className="bg-white shadow sticky top-0 z-40">
      <div className="max-w-6xl mx-auto px-4 py-4">
        <div className="flex justify-between items-center">
          <Link href="/" className="text-2xl font-bold text-primary">
            🗳️ Voting System
          </Link>

          {isAuthenticated() && user ? (
            <div className="flex items-center gap-4">
              <span className="text-sm text-gray-600">
                {user.role === 'admin' ? '👤 Admin' : '👥 Voter'}
              </span>
              <Button onClick={handleLogout} variant="outline" size="sm">
                Logout
              </Button>
            </div>
          ) : (
            <div className="flex gap-2">
              <Button asChild variant="outline" size="sm">
                <Link href="/register">Register</Link>
              </Button>
              <Button asChild size="sm">
                <Link href="/verify/aadhaar">Verify</Link>
              </Button>
            </div>
          )}
        </div>

        {/* Navigation Menu */}
        {isAuthenticated() && user && (
          <nav className="mt-4 flex gap-6 border-t pt-4">
            {user.role === 'voter' ? (
              <>
                <Link href="/dashboard" className="text-sm font-medium text-gray-700 hover:text-primary">
                  Dashboard
                </Link>
                <Link href="/elections" className="text-sm font-medium text-gray-700 hover:text-primary">
                  Elections
                </Link>
              </>
            ) : (
              <>
                <Link href="/admin/dashboard" className="text-sm font-medium text-gray-700 hover:text-primary">
                  Dashboard
                </Link>
                <Link href="/admin/elections" className="text-sm font-medium text-gray-700 hover:text-primary">
                  Elections
                </Link>
                <Link href="/admin/voters" className="text-sm font-medium text-gray-700 hover:text-primary">
                  Voters
                </Link>
                <Link href="/admin/results" className="text-sm font-medium text-gray-700 hover:text-primary">
                  Results
                </Link>
              </>
            )}
          </nav>
        )}
      </div>
    </header>
  );
}
