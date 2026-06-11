import { create } from 'zustand';

/**
 * Global UI state — sidebar open/close, modal control, loading overlay.
 * Isolated to UI concerns only; server state lives in TanStack Query.
 */

interface UiState {
  sidebarOpen: boolean;
  toggleSidebar: () => void;
  setSidebarOpen: (open: boolean) => void;

  loadingOverlay: boolean;
  setLoadingOverlay: (loading: boolean) => void;

  globalError: string | null;
  setGlobalError: (error: string | null) => void;
}

export const useUiStore = create<UiState>((set) => ({
  sidebarOpen: false,
  toggleSidebar: () => set((s) => ({ sidebarOpen: !s.sidebarOpen })),
  setSidebarOpen: (open) => set({ sidebarOpen: open }),

  loadingOverlay: false,
  setLoadingOverlay: (loading) => set({ loadingOverlay: loading }),

  globalError: null,
  setGlobalError: (error) => set({ globalError: error }),
}));
