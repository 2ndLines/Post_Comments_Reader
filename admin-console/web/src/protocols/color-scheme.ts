export const COLOR_SCHEME_STORAGE_KEY = "color-scheme";

export type ColorSchemePreference = "light" | "dark" | "light dark";
export type ResolvedColorScheme = "light" | "dark";

function getDarkMediaQuery(): MediaQueryList | null {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return null;
  }
  return window.matchMedia("(prefers-color-scheme: dark)");
}

export function getSystemColorScheme(): ResolvedColorScheme {
  return getDarkMediaQuery()?.matches ? "dark" : "light";
}

export function readStoredColorScheme(): ColorSchemePreference {
  if (typeof window === "undefined") {
    return "light dark";
  }
  try {
    const raw = window.localStorage.getItem(COLOR_SCHEME_STORAGE_KEY);
    if (raw === "light" || raw === "dark") {
      return raw;
    }
  } catch {
    // Storage access may be restricted in privacy-hardened contexts.
  }
  return "light dark";
}

export function resolveEffectiveColorScheme(pref: ColorSchemePreference): ResolvedColorScheme {
  if (pref === "light" || pref === "dark") {
    return pref;
  }
  return getSystemColorScheme();
}

export function applyColorSchemeMeta(pref: ColorSchemePreference): void {
  if (typeof document === "undefined") {
    return;
  }
  let meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (!meta) {
    meta = document.createElement("meta");
    meta.name = "color-scheme";
    document.head.appendChild(meta);
  }
  meta.content = pref;
}

export function syncColorSchemeFromStorage(): ResolvedColorScheme {
  const pref = readStoredColorScheme();
  applyColorSchemeMeta(pref);
  return resolveEffectiveColorScheme(pref);
}

export function toggleColorScheme(): ResolvedColorScheme {
  const currentEffective = resolveEffectiveColorScheme(readStoredColorScheme());
  const target: ResolvedColorScheme = currentEffective === "dark" ? "light" : "dark";
  const nextPref: ColorSchemePreference = target === getSystemColorScheme() ? "light dark" : target;

  try {
    if (nextPref === "light dark") {
      window.localStorage.removeItem(COLOR_SCHEME_STORAGE_KEY);
    } else {
      window.localStorage.setItem(COLOR_SCHEME_STORAGE_KEY, nextPref);
    }
  } catch {
    // Ignore storage quota or privacy-mode failures.
  }

  applyColorSchemeMeta(nextPref);
  return target;
}

export function subscribeColorSchemeChanges(
  onEffectiveChange: (next: ResolvedColorScheme) => void,
): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }

  const handleStorage = (ev: StorageEvent) => {
    if (ev.key === null || ev.key === COLOR_SCHEME_STORAGE_KEY) {
      onEffectiveChange(syncColorSchemeFromStorage());
    }
  };

  const mediaQuery = getDarkMediaQuery();
  const handleSystemChange = () => {
    const pref = readStoredColorScheme();
    if (pref === "light dark") {
      applyColorSchemeMeta("light dark");
      onEffectiveChange(getSystemColorScheme());
    }
  };

  window.addEventListener("storage", handleStorage);
  mediaQuery?.addEventListener("change", handleSystemChange);

  return () => {
    window.removeEventListener("storage", handleStorage);
    mediaQuery?.removeEventListener("change", handleSystemChange);
  };
}
