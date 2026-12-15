/**
 * The primitives every upstream narrower is written in. Each service
 * narrows its own upstream by hand, field by field (an upstream rename
 * must fail a composition, never change a contract silently); these are
 * only the tests those narrowers share.
 */

/**
 * Narrow an upstream's list row by row, leaving out the rows `narrow`
 * answers null for. One row that does not fit is that row's problem; when
 * none of them fits the shape itself has changed, and an empty view would
 * replace the last good one while looking healthy, so that throws. A list
 * that arrives empty is the upstream saying there is nothing.
 */
export function narrowRows<In, Out>(
  what: string,
  rows: readonly In[],
  narrow: (row: In) => Out | null
): Out[] {
  const kept = rows.map(narrow).filter((row) => row !== null);
  if (rows.length > 0 && kept.length === 0) {
    throw new Error(`${what}: none of ${rows.length} rows could be read`);
  }
  return kept;
}

/** A JSON object: not null, not an array. */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A finite number — never NaN or ±Infinity. */
export const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

/** Trimmed text, or null for anything else (blank included). */
export const textOrNull = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : null;
