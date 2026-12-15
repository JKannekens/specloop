/** Shorter lines, like `});` or `else:`, are in any file, so they say nothing about a test. */
const MIN_LENGTH = 8;

/**
 * Takes the lines of the acceptance tests out of a message for the builder, which must never see
 * them. Runners and compilers quote the line that failed, often with something around it
 * (`>   assert clamp(5) == 3`), so a line goes when it contains a whole line of a test.
 */
export function withoutTestLines(message: string, sources: readonly string[]): string {
  const hidden = new Set(sources.flatMap((s) => s.split("\n").map((l) => l.trim())).filter((l) => l.length >= MIN_LENGTH));
  if (!hidden.size) return message;
  const quotes = (line: string) => [...hidden].some((h) => line.includes(h));
  return message
    .split("\n")
    .filter((l) => !quotes(l))
    .join("\n");
}
