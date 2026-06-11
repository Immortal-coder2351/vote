'use client';

import { createContext, useContext, useCallback, ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { useAuthStore } from '@/store/auth.store';
import type { UserRole } from '@voting/shared';

/**
 * AuthProvider — exposes JWT-based auth context for role-gated routing.
 * Requirements 5.3–5.5: JWT validation, role enforcement, session management.
 * Requirements 10.4, 11.3, 11.5: role-gated access, logout, route protection.
 */

interface AuthUser {
  sub: string;
  role: UserRole;
  exp: number;
  verificationComplete: boolean;
}

interface AuthContextType {
  user: AuthUser | null;
  role: UserRole | null;
  token: string | null;
  isAuthenticated: boolean;
  isAdmin: boolean;
  isVoter: boolean;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  role: null,
  token: null,
  isAuthenticated: false,
  isAdmin: false,
  isVoter: false,
  logout: async () => {},
});

export function AuthProvider({ children }: { children: ReactNode }) {
  const { user, token, clearAuth, isAuthenticated: checkAuth } = useAuthStore();
  const router = useRouter();

  const logout = useCallback(async () => {
    try {
      if (token) {
        await fetch(`${process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:4000/api/v1'}/mock/auth/logout`, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
        });
      }
    } catch {
      // Swallow network errors — clear local state regardless
    } finally {
      clearAuth();
      router.push('/');
    }
  }, [token, clearAuth, router]);

  const isAuthenticated = checkAuth();

  const value: AuthContextType = {
    user,
    role: user?.role ?? null,
    token,
    isAuthenticated,
    isAdmin: isAuthenticated && user?.role === 'admin',
    isVoter: isAuthenticated && user?.role === 'voter',
    logout,
  };

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return context;
}
