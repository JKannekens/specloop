/**
 * Checks for the eval project's constitution (evals/.specify/memory/constitution.md). Two of its
 * rules can be checked from the code alone, and neither agent follows them unprompted:
 * - II: every export in src/ has a JSDoc comment (the builder)
 * - III: every test file starts with a comment that quotes its clause (the test agent)
 * Rules I and IV are not checked: the agents already followed them before seeing the constitution.
 */
import ts from "typescript";

const isSource = (p: string) => p.startsWith("src/") && /\.tsx?$/.test(p) && !/\.(test|spec)\.tsx?$/.test(p) && !p.endsWith(".d.ts");

function exportsOf(path: string, text: string): { name: string; documented: boolean }[] {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const hasDoc = (node: ts.Node) => ts.getJSDocCommentsAndTags(node).some((d) => ts.isJSDoc(d));
  const local = new Map<string, ts.Node[]>(); // declarations by name, for `export { name }`
  const found: { name: string; node: ts.Node }[] = [];

  for (const stmt of file.statements) {
    const exported = ts.canHaveModifiers(stmt) && (ts.getModifiers(stmt) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    const names: { name: string; node: ts.Node }[] = ts.isVariableStatement(stmt)
      ? stmt.declarationList.declarations.map((d) => ({ name: d.name.getText(file), node: stmt })) // the doc sits on the statement
      : (ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt) || ts.isInterfaceDeclaration(stmt) ||
          ts.isTypeAliasDeclaration(stmt) || ts.isEnumDeclaration(stmt))
        ? [{ name: stmt.name?.text ?? "default", node: stmt }]
        : [];
    for (const n of names) local.set(n.name, [...(local.get(n.name) ?? []), n.node]);
    if (exported) found.push(...names);
    if (ts.isExportAssignment(stmt)) found.push({ name: "default", node: stmt });
    if (ts.isExportDeclaration(stmt) && !stmt.moduleSpecifier && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
      for (const el of stmt.exportClause.elements) {
        const target = (el.propertyName ?? el.name).text;
        for (const node of local.get(target) ?? [el]) found.push({ name: el.name.text, node });
      }
    }
  }
  // Overloads and `export { x }` can name one export several times: documented if any has a doc.
  const byName = new Map<string, boolean>();
  for (const { name, node } of found) byName.set(name, (byName.get(name) ?? false) || hasDoc(node));
  return [...byName].map(([name, documented]) => ({ name, documented }));
}

/** Rule II: exported declarations in src/ (not test files) without a JSDoc comment. */
export function checkDocs(src: Record<string, string>): { exported: number; undocumented: string[] } {
  const all = Object.entries(src)
    .filter(([p]) => isSource(p))
    .flatMap(([p, text]) => exportsOf(p, text).map((e) => ({ ...e, where: `${p} › ${e.name}` })));
  return { exported: all.length, undocumented: all.filter((e) => !e.documented).map((e) => e.where) };
}

/**
 * Rule III: test files for target clauses (tests/<CLAUSE-ID>.test.ts) whose opening comment does
 * not quote the clause. Quoting means the comments before the first line of code name the clause
 * ID and its Given, When and Then.
 */
export function checkQuotes(tests: Record<string, string>): { files: number; unquoted: string[] } {
  const files = Object.entries(tests).filter(([p]) => /^tests\/[A-Z]+\d*-[A-Z]*\d+\.test\.ts$/.test(p));
  const unquoted = files
    .filter(([path, text]) => {
      const id = path.slice("tests/".length, -".test.ts".length);
      const opening = (ts.getLeadingCommentRanges(text, 0) ?? []).map((r) => text.slice(r.pos, r.end)).join("\n");
      return !(opening.includes(id) && ["given", "when", "then"].every((w) => new RegExp(`\\b${w}\\b`, "i").test(opening)));
    })
    .map(([p]) => p);
  return { files: files.length, unquoted };
}
