/**
 * Build an ILIKE "contains" pattern from user search text. LIKE metacharacters
 * (%, _ and the escape character itself) are escaped so a search for "AB_12"
 * or "50%" matches literally instead of acting as a wildcard.
 */
export function containsLikePattern(value: string): string {
  return `%${value.replace(/[\\%_]/g, "\\$&")}%`;
}
