import { useCallback, useState } from "react";

export function readUrlQueryParam<T extends string>(
  key: string,
  validValues: readonly T[],
  fallback: T,
): T {
  if (typeof window === "undefined") {
    return fallback;
  }
  const raw = new URLSearchParams(window.location.search).get(key);
  if (raw && (validValues as readonly string[]).includes(raw)) {
    return raw as T;
  }
  return fallback;
}

export function readOptionalUrlParam(key: string): string | null {
  if (typeof window === "undefined") {
    return null;
  }
  const raw = new URLSearchParams(window.location.search).get(key);
  return raw && raw.trim().length > 0 ? raw : null;
}

export function updateUrlQueryParams(patch: Record<string, string | null | undefined>): void {
  if (typeof window === "undefined") {
    return;
  }
  const url = new URL(window.location.href);
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) {
      continue;
    }
    if (value === null || value === "") {
      url.searchParams.delete(key);
    } else {
      url.searchParams.set(key, value);
    }
  }
  window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
}

export function writeUrlQueryParam(key: string, value: string | null): void {
  updateUrlQueryParams({ [key]: value });
}

export function useUrlQueryParam<T extends string>(
  key: string,
  validValues: readonly T[],
  fallback: T,
): [T, (nextValue: T) => void] {
  const [value, setValue] = useState<T>(() => readUrlQueryParam(key, validValues, fallback));

  const setSyncedValue = useCallback(
    (nextValue: T) => {
      setValue(nextValue);
      writeUrlQueryParam(key, nextValue === fallback ? null : nextValue);
    },
    [fallback, key],
  );

  return [value, setSyncedValue];
}
