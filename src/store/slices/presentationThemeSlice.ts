import type { StateCreator } from "zustand";
import type { PresentationTheme } from "../../lib/tauri";
import type { AppState } from "../app";

export const SONG_THEME_SAME_KEY = "scriptura.songs.themeSameAsScripture";
export const SONG_THEME_ID_KEY = "scriptura.songs.themeId";

function readBool(key: string, fallback: boolean): boolean {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "boolean" ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function readNullableString(key: string): string | null {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "string" && parsed.trim().length > 0 ? parsed : null;
  } catch {
    return null;
  }
}

function writePref(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage unavailable */
  }
}

export interface PresentationThemeSlice {
  presentationThemes: PresentationTheme[];
  activePresentationTheme: PresentationTheme | null;
  songThemeSameAsScripture: boolean;
  songThemeId: string | null;
  hydratePresentationThemes: (themes: PresentationTheme[]) => void;
  setActivePresentationTheme: (theme: PresentationTheme | null) => void;
  setSongThemeSameAsScripture: (same: boolean) => void;
  setActiveSongTheme: (theme: PresentationTheme | null) => void;
}

export function selectEffectiveSongTheme(
  state: Pick<
    PresentationThemeSlice,
    "presentationThemes" | "activePresentationTheme" | "songThemeSameAsScripture" | "songThemeId"
  >,
): PresentationTheme | null {
  if (state.songThemeSameAsScripture) return state.activePresentationTheme;
  if (!state.songThemeId) return state.activePresentationTheme;
  return state.presentationThemes.find((t) => t.id === state.songThemeId) ?? state.activePresentationTheme;
}

export const createPresentationThemeSlice: StateCreator<AppState, [], [], PresentationThemeSlice> = (set) => ({
  presentationThemes: [],
  activePresentationTheme: null,
  songThemeSameAsScripture: readBool(SONG_THEME_SAME_KEY, true),
  songThemeId: readNullableString(SONG_THEME_ID_KEY),
  hydratePresentationThemes: (themes) =>
    set((state) => {
      const nextActive = themes.find((theme) => theme.is_default) ?? themes[0] ?? null;
      const keepSongThemeId =
        state.songThemeId && themes.some((theme) => theme.id === state.songThemeId)
          ? state.songThemeId
          : null;
      if (state.songThemeId && !keepSongThemeId) {
        writePref(SONG_THEME_ID_KEY, null);
      }
      return {
        presentationThemes: themes,
        activePresentationTheme: nextActive,
        songThemeId: keepSongThemeId,
      };
    }),
  setActivePresentationTheme: (activePresentationTheme) => set({ activePresentationTheme }),
  setSongThemeSameAsScripture: (same) =>
    set((state) => {
      writePref(SONG_THEME_SAME_KEY, same);
      if (same) {
        return { songThemeSameAsScripture: true };
      }
      const existingValid =
        state.songThemeId && state.presentationThemes.some((theme) => theme.id === state.songThemeId)
          ? state.songThemeId
          : null;
      const nextSongThemeId = existingValid ?? state.activePresentationTheme?.id ?? null;
      writePref(SONG_THEME_ID_KEY, nextSongThemeId);
      return {
        songThemeSameAsScripture: false,
        songThemeId: nextSongThemeId,
      };
    }),
  setActiveSongTheme: (theme) =>
    set(() => {
      const nextId = theme?.id ?? null;
      writePref(SONG_THEME_ID_KEY, nextId);
      if (nextId !== null) {
        writePref(SONG_THEME_SAME_KEY, false);
        return {
          songThemeSameAsScripture: false,
          songThemeId: nextId,
        };
      }
      return { songThemeId: null };
    }),
});
