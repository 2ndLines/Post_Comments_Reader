export type ClassValue = string | false | null | undefined;

export function cn(...inputs: readonly ClassValue[]): string {
  return inputs
    .filter((entry): entry is string => typeof entry === "string" && entry.length > 0)
    .join(" ");
}
