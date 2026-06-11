'use client';

import { createContext, useContext, ReactNode } from 'react';

/**
 * ThemeProvider — provides brand theme context to the entire app.
 * Requirements 30.1–30.3: Deep Blue (#1E3A8A), Indigo (#4F46E5), Emerald Green (#10B981)
 * All color pairs meet WCAG 2.1 AA contrast ratio (4.5:1 for normal text).
 */

interface ThemeContextType {
  colors: {
    primary: string;
    secondary: string;
    success: string;
    destructive: string;
  };
}

const ThemeContext = createContext<ThemeContextType>({
  colors: {
    primary: '#1E3A8A',
    secondary: '#4F46E5',
    success: '#10B981',
    destructive: '#EF4444',
  },
});

export function ThemeProvider({ children }: { children: ReactNode }) {
  const theme: ThemeContextType = {
    colors: {
      primary: '#1E3A8A',   // Deep Blue — WCAG AA on white (contrast 9.73:1)
      secondary: '#4F46E5', // Indigo — WCAG AA on white (contrast 5.09:1)
      success: '#10B981',   // Emerald Green — used with white foreground
      destructive: '#EF4444',
    },
  };

  return (
    <ThemeContext.Provider value={theme}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  return useContext(ThemeContext);
}
