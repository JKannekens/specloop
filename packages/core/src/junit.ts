import { SaxesParser } from "saxes";
import type { TestReport } from "./results.js";

/** One `<testcase>`, with its failures and errors, as the runner wrote them. */
export interface JUnitCase {
  name: string;
  classname: string;
  /** The testcase's file, else the nearest suite's, else "". Not every runner writes one. */
  file: string;
  /** The name of the nearest suite that has one, else "". In some reports only that says which package failed. */
  suite: string;
  skipped: boolean;
  problems: { kind: "failure" | "error"; message: string; text: string }[];
}

export interface JUnitOptions {
  /**
   * Recognizes a test case that stands for a file that failed to load, and says which file. There
   * is no standard for it: each runner writes it its own way, and some leave the file out altogether.
   */
  loadError?(c: JUnitCase): { file: string; message: string } | undefined;
}

/**
 * Reads JUnit XML, the report format most test runners can write. Several reports become one, for
 * runners that write a file per class.
 *
 * A failure's message is its `message` attribute, and its text only when there is none or it just
 * says "Failed". The text is often a whole traceback, and in some runners it quotes the test.
 */
export function fromJUnitXml(xml: string | readonly string[], options: JUnitOptions = {}): TestReport {
  const out: TestReport = { loadErrors: [], tests: [] };
  for (const doc of typeof xml === "string" ? [xml] : xml) {
    for (const c of readCases(doc)) {
      const broken = options.loadError?.(c);
      if (broken) {
        out.loadErrors.push(broken);
        continue;
      }
      out.tests.push({
        file: c.file,
        // Some runners repeat the class in the name.
        name: c.classname && !c.name.startsWith(c.classname) ? `${c.classname} ${c.name}` : c.name,
        status: c.problems.length ? "failed" : c.skipped ? "skipped" : "passed",
        messages: c.problems.map((p) => (SAYS_NOTHING.test(p.message) ? p.text || p.message : p.message)),
      });
    }
  }
  return out;
}

const SAYS_NOTHING = /^\W*(?:(?:the )?test )?(?:failed|failure|error)?\W*$/i;

function readCases(xml: string): JUnitCase[] {
  const cases: JUnitCase[] = [];
  /** The file of each open suite, or its parent's: suites can be nested. */
  const files: string[] = [];
  const suites: string[] = [];
  let current: JUnitCase | undefined;
  let problem: JUnitCase["problems"][number] | undefined;
  let depth = 0;

  const parser = new SaxesParser();
  parser.on("opentag", ({ name, attributes: a }) => {
    if (depth++ === 0 && name !== "testsuites" && name !== "testsuite") throw new Error(`Not a JUnit XML report: it starts with <${name}>`);
    if (name === "testsuite") {
      files.push(a.file || files.at(-1) || "");
      suites.push(a.name || suites.at(-1) || "");
    } else if (name === "testcase") current = { name: a.name ?? "", classname: a.classname ?? "", file: a.file || files.at(-1) || "", suite: suites.at(-1) ?? "", skipped: false, problems: [] };
    else if (current && (name === "failure" || name === "error")) current.problems.push((problem = { kind: name, message: a.message ?? "", text: "" }));
    else if (current && name === "skipped") current.skipped = true;
  });
  const text = (t: string) => {
    if (problem) problem.text += t;
  };
  parser.on("text", text);
  parser.on("cdata", text);
  parser.on("closetag", ({ name }) => {
    depth--;
    if (name === "testsuite") {
      files.pop();
      suites.pop();
    } else if (name === "failure" || name === "error") {
      if (problem) problem.text = problem.text.trim();
      problem = undefined;
    } else if (name === "testcase" && current) {
      cases.push(current);
      current = undefined;
    }
  });
  parser.write(withoutControlCharacters(xml)).close();
  return cases;
}

/**
 * Terminal colour codes in a failure message, raw or as `&#27;`, aren't allowed in XML, but runners
 * write them anyway. One of them would make the whole report unreadable.
 */
const withoutControlCharacters = (xml: string) =>
  xml.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]|&#(?:x0*(?:[0-8bcef]|1[0-9a-f])|0*(?:[0-8]|1[124-9]|2\d|3[01]));/gi, "");
