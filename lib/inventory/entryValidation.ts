import type { CountEntry } from "@/types/inventory";

// Upper bound on entries accepted in one submission. A real count session is
// a few hundred lines at most; this just rejects absurd payloads.
export const MAX_ENTRIES_PER_SUBMISSION = 5000;

/**
 * Runtime check that an unknown value (e.g. parsed JSON from a request body)
 * has the shape of a CountEntry. TypeScript types disappear at runtime, so
 * anything coming over the network has to be validated like this.
 */
export function isCountEntry(value: unknown): value is CountEntry {
  if (!value || typeof value !== "object") {
    return false;
  }

  const entry = value as Record<string, unknown>;

  return (
    typeof entry.id === "string" &&
    entry.id.length > 0 &&
    typeof entry.productId === "string" &&
    entry.productId.length > 0 &&
    typeof entry.productName === "string" &&
    typeof entry.quantity === "number" &&
    Number.isSafeInteger(entry.quantity) &&
    entry.quantity !== 0 &&
    typeof entry.rawText === "string" &&
    (entry.source === "typed" || entry.source === "voice") &&
    typeof entry.createdAt === "string" &&
    !Number.isNaN(Date.parse(entry.createdAt))
  );
}
