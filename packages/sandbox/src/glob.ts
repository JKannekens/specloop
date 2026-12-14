/**
 * A small glob matcher for project settings (`exclude`, `protect`), with .gitignore-like rules:
 * - `*` matches within one path segment, `**` across segments, `?` one character
 * - `{a,b}` matches either alternative, and `[abc]` one of the characters
 * - a pattern without a slash matches a file or folder name at any depth: `*.pem`, `.env*`
 * - a pattern that ends in `/` matches everything under that folder: `.github/`
 * - a pattern with a slash is anchored at the project root: `src/legacy/**`
 * A pattern that matches a folder matches every file under it.
 */
export function globToRegExp(glob: string): RegExp {
  let g = glob.trim().replace(/\\/g, "/");
  const anchored = g.replace(/\/$/, "").includes("/");
  g = g.replace(/^\//, "").replace(/\/$/, "");
  let re = "";
  for (let i = 0; i < g.length; i++) {
    const c = g[i]!;
    if (c === "*") {
      if (g[i + 1] === "*") {
        const slash = g[i + 2] === "/";
        re += slash ? "(?:.*/)?" : ".*";
        i += slash ? 2 : 1;
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else if (c === "{") {
      const end = g.indexOf("}", i);
      if (end < 0) re += "\\{";
      else {
        re += `(?:${g.slice(i + 1, end).split(",").map(escape).join("|")})`;
        i = end;
      }
    } else if (c === "[") {
      const end = g.indexOf("]", i);
      if (end < 0) re += "\\[";
      else {
        re += `[${g.slice(i + 1, end).replace(/\\/g, "\\\\")}]`;
        i = end;
      }
    } else re += escape(c);
  }
  return new RegExp(`^${anchored ? "" : "(?:.*/)?"}${re}(?:/.*)?$`);
}

const escape = (s: string) => s.replace(/[.+^$()|\\/]/g, "\\$&");

/** Whether a path relative to the project root matches any of the globs. */
export function matchesAny(path: string, globs: readonly (string | RegExp)[]): boolean {
  return globs.some((g) => (typeof g === "string" ? globToRegExp(g) : g).test(path));
}
