import { create } from "zustand";

/** Whether the stage display window is open. Kept in step with the window by useStageWindow. */
export const useStageStore = create<{
  active: boolean;
  setActive: (active: boolean) => void;
  error: string | null;
  setError: (error: string | null) => void;
}>((set) => ({
  active: false,
  error: null,
  setError: (error) => set({ error }),
  setActive: (active) => set({ active }),
}));
