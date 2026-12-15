# Describing a toolchain

specloop has one built-in toolchain for existing code: TypeScript tested with vitest. For anything
else, describe the toolchain in the project's settings: which Docker image to use, how to install,
how to run the tests and how to read the results. Then press **Try** on the project page to see
whether the description works, before any run uses it.

The quickest start is to copy one that works. CI tries every one of these on a small project:

| Project | Toolchain |
|---|---|
| Python with uv and pytest | [python-uv](../packages/agents/test/fixtures/stacks/python-uv/toolchain.json) |
| Python with a `requirements.txt` | [python-requirements](../packages/agents/test/fixtures/stacks/python-requirements/toolchain.json) |
| Go | [go](../packages/agents/test/fixtures/stacks/go/toolchain.json) |
| Java with Maven and JUnit 5 | [java-maven](../packages/agents/test/fixtures/stacks/java-maven/toolchain.json) |
| PHP with Composer and PHPUnit | [php-composer](../packages/agents/test/fixtures/stacks/php-composer/toolchain.json) |
| TypeScript with Jest | [typescript-jest](../packages/agents/test/fixtures/stacks/typescript-jest/toolchain.json) |
| JavaScript with Node's own test runner | [node-test](../packages/agents/test/fixtures/stacks/node-test/toolchain.json) |

Put the object in `.specloop/projects.json` and restart the server:

```json
{
  "projects": [
    { "id": "shop", "root": "../shop", "settings": { "code": "project", "toolchain": { "name": "python-pytest", "image": "…" } } }
  ]
}
```

In the samples, change the imports to something your project really has.

## Fields

| Field | What it is |
|---|---|
| `name` | A name for the run page, in lowercase. Not the name of a built-in toolchain |
| `image` | The Docker image everything runs in. It must have the language, because commands don't run as root |
| `install.command` | Installs the dependencies, in the project's folder (`/work`). The only step with network access |
| `install.inputs` | The files that decide what gets installed, one of which pins the versions. A change to one installs again |
| `install.folders` | The folders the install leaves, e.g. `.venv`. They're cached, and read-only for every later command |
| `install.scratch` | Folders inside those that tools write to while they run. Usually none |
| `env` | Environment variables for the test commands and checks, not for the install |
| `suite` | The project's own tests: the command (`run`) and the report it writes (`report`, a path or a glob) |
| `acceptance` | The same for one feature's acceptance tests. `{dir}` is their folder. It must run those tests only |
| `format` | `junit-xml` (the default) or `jest-json` (what Jest's `--json` writes) |
| `acceptanceDir` | Where acceptance tests go, when `tests/acceptance` doesn't suit the language. The project's own `acceptanceDir` setting goes first |
| `acceptanceFile` | The file for one clause, inside the feature's folder. Must contain `{clause}` |
| `testFiles` | Globs for test files. The builder can't change the ones that exist |
| `protect` | More globs the builder can't change. Manifests, lockfiles and test config with well-known names are always on the list |
| `missingCode` | A pattern for the error when a test uses code that doesn't exist yet. Before the feature is built that's expected, so the test isn't sent back for repair |
| `loadError` | A pattern for a JUnit entry that stands for a whole file that didn't load. It's matched on the entry's class, name and message |
| `checks` | Commands the builder can run. The default is the suite. One named `typecheck` is also checked after each build |
| `prompts` | What the agents are told: `language`, `testFramework`, and optionally `testNames` and `testImports` |
| `samples` | The four sample tests for **Try**, see below |

**Placeholders.** `{feature}` and `{clause}` are the IDs as identifiers, because a file's name is often
also a module's or a class's: `003-export-csv` becomes `f003_export_csv`, and `US1-AS2` becomes
`US1_AS2`. `{feature}` also works in the two test commands.

**The sandbox.** Test commands have no network. Only the project's folder and `/tmp` can be written,
and programs can't be started from `/tmp`. Reports and caches can go in a folder like `.specloop/`:
it's gone after the command.

**A folder per clause.** In a compiled language, one test that doesn't compile stops the others in its
package. If the language allows it, give each clause its own: `{clause}/acceptance_test.go`.

## Try

**Try** runs at the commit you have checked out, makes no model calls, and checks:

| Check | Passes when |
|---|---|
| The install works | it succeeds and leaves the folders in `install.folders` |
| The project's tests run | there's a report, and at least one test passes without a network (or the project has no tests) |
| The test files are recognised | `testFiles` matches every test file the report names |
| A test that passes counts as passed | the first sample passes under its clause ID, and no other tests ran |
| A test that fails counts as failed | the second sample fails |
| The builder isn't shown the test | the failure's message doesn't have the marker from the second sample |
| Missing code is recognised | the third sample fails, and an error that stops it from loading matches `missingCode` |
| A broken test is recognised | the fourth sample doesn't load, and its error doesn't match `missingCode` |

The samples are small tests, one per file, with `{clause}` where the clause ID goes:

- `passes` imports something from the project and passes
- `fails` fails, with `specloop-hidden` in a comment on the line that fails
- `missingCode` uses code that doesn't exist
- `broken` has a syntax error

Without samples, only the first three checks run. Then nothing shows that a failing test is seen as
failing, which every result depends on, so add them.

The result is kept until the server restarts. A run doesn't require a successful try.
