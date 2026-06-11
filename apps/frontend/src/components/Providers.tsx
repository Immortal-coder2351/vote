'use client';

import { ReactNode, useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '@/components/ThemeProvider';
import { AuthProvider } from '@/components/AuthProvider';
import { ToastProvider } from '@/components/Toast';
import { ErrorBoundary } from '@/components/ErrorBoundary';

/**
 * Providers — wraps the entire app in the correct provider hierarchy:
 *
 *   <QueryClientProvider>  — TanStack Query with staleTime: 300_000 ms
 *     <ThemeProvider>       — brand colors + theme context
 *       <AuthProvider>      — JWT context + role-gated routing
 *         <ToastProvider>   — global notification toasts
 *           {children}
 *         </ToastProvider>
 *       </AuthProvider>
 *     </ThemeProvider>
 *   </QueryClientProvider>
 *
 * Requirements: 29.1, 30.1–30.5, 5.3–5.5
 */
export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 300_000, // 5 minutes — data stays fresh before background refetch
            retry: 1,
          },
        },
      }),
  );

  return (
    <QueryClientProvider client={queryClient}>
      <ErrorBoundary>
        <ThemeProvider>
          <AuthProvider>
            <ToastProvider>{children}</ToastProvider>
          </AuthProvider>
        </ThemeProvider>
      </ErrorBoundary>
    </QueryClientProvider>
  );
}
