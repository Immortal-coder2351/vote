import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { UserRole } from '@voting/shared';

/**
 * Auth state — stores the decoded JWT claims for UI-layer role-gating.
 * The raw token is stored in localStorage via the persist middleware.
 * Requirement 5.3: validate JWT signature on every request (done in api.ts).
 */

interface AuthUser {
  sub: string;
  role: UserRole;
  exp: number;
  verificationComplete: boolean;
}

interface AuthState {
  token: string | null;
  user: AuthUser | null;
  setAuth: (token: string, user: AuthUser) => void;
  clearAuth: () => void;
  isAuthenticated: () => boolean;
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set, get) => ({
      token: null,
      user: null,

      setAuth: (token, user) => {
        set({ token, user });
        if (typeof window !== 'undefined') {
          localStorage.setItem('voting_token', token);
        }
      },

      clearAuth: () => {
        set({ token: null, user: null });
        if (typeof window !== 'undefined') {
          localStorage.removeItem('voting_token');
        }
      },

      isAuthenticated: () => {
        const { user } = get();
        if (!user) return false;
        return Date.now() / 1000 < user.exp;
      },
    }),
    {
      name: 'voting-auth',
      partialize: (state) => ({ token: state.token, user: state.user }),
    },
  ),
);
