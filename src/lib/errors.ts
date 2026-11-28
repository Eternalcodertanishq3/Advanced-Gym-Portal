// ═══════════════════════════════════════════════════════════════
// 🦅 GymFlow SaaS — Shared Error Utility
// Centralizes the error message extraction pattern that was
// duplicated 101+ times across all server action files.
// ═══════════════════════════════════════════════════════════════

/**
 * Safely extracts a human-readable error message from an unknown caught value.
 * Replaces the pattern: `error instanceof Error ? error.message : String(error)`
 *
 * @param error The caught error value (unknown type)
 * @param fallback A default message if the error message is empty
 * @returns A string error message
 */
export function getErrorMessage(error: unknown, fallback = "Something went wrong"): string {
  if (error instanceof Error) {
    return error.message || fallback;
  }
  const str = String(error);
  return str || fallback;
}
