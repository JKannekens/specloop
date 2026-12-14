import type { StoredEvent } from "../src/api.js";

/** Events of a real demo run (002-slugify, scripted model), recorded from the server. Typed, so a change
 * to the event format fails the typecheck here. */
export const demoEvents: StoredEvent[] = [
 {
  "at": 1797185939912,
  "type": "run-start",
  "targets": [
   "US1-AS1",
   "US1-AS2",
   "US1-AS3"
  ],
  "model": "scripted",
  "sandbox": "local",
  "limits": {
   "iterations": 4,
   "tokens": 3000000
  },
  "seq": 1
 },
 {
  "at": 1797185939915,
  "type": "agent-start",
  "agent": "test-agent",
  "iteration": 1,
  "seq": 2
 },
 {
  "at": 1797185940716,
  "type": "usage",
  "agent": "test-agent",
  "tokens": {
   "input": 1000,
   "output": 200
  },
  "seq": 3
 },
 {
  "at": 1797185940718,
  "type": "tool",
  "agent": "test-agent",
  "name": "write_file",
  "ok": true,
  "path": "tests/US1-AS1.test.ts",
  "seq": 4
 },
 {
  "at": 1797185940718,
  "type": "tool",
  "agent": "test-agent",
  "name": "write_file",
  "ok": true,
  "path": "tests/US1-AS2.test.ts",
  "seq": 5
 },
 {
  "at": 1797185940719,
  "type": "tool",
  "agent": "test-agent",
  "name": "write_file",
  "ok": true,
  "path": "tests/US1-AS3.test.ts",
  "seq": 6
 },
 {
  "at": 1797185940719,
  "type": "tool",
  "agent": "test-agent",
  "name": "write_file",
  "ok": false,
  "refused": true,
  "path": "src/index.ts",
  "seq": 7
 },
 {
  "at": 1797185941519,
  "type": "usage",
  "agent": "test-agent",
  "tokens": {
   "input": 2000,
   "output": 400
  },
  "seq": 8
 },
 {
  "at": 1797185941519,
  "type": "tool",
  "agent": "test-agent",
  "name": "finish",
  "ok": true,
  "seq": 9
 },
 {
  "at": 1797185941521,
  "type": "agent-end",
  "agent": "test-agent",
  "iteration": 1,
  "stop": "finished",
  "turns": 2,
  "summary": "Tests written for US1-AS1..3.",
  "seq": 10
 },
 {
  "at": 1797185941525,
  "type": "files",
  "stage": "tests",
  "iteration": 1,
  "paths": [
   "tests/US1-AS1.test.ts",
   "tests/US1-AS2.test.ts",
   "tests/US1-AS3.test.ts"
  ],
  "seq": 11
 },
 {
  "at": 1797185942420,
  "type": "vacuous-tests",
  "clauses": [
   "US1-AS3"
  ],
  "seq": 12
 },
 {
  "at": 1797185942420,
  "type": "agent-start",
  "agent": "builder",
  "iteration": 1,
  "seq": 13
 },
 {
  "at": 1797185943221,
  "type": "usage",
  "agent": "builder",
  "tokens": {
   "input": 3000,
   "output": 600
  },
  "seq": 14
 },
 {
  "at": 1797185943221,
  "type": "tool",
  "agent": "builder",
  "name": "read_file",
  "ok": false,
  "refused": true,
  "path": "tests/US1-AS1.test.ts",
  "seq": 15
 },
 {
  "at": 1797185943222,
  "type": "tool",
  "agent": "builder",
  "name": "write_file",
  "ok": true,
  "path": "src/index.ts",
  "seq": 16
 },
 {
  "at": 1797185944022,
  "type": "usage",
  "agent": "builder",
  "tokens": {
   "input": 4000,
   "output": 800
  },
  "seq": 17
 },
 {
  "at": 1797185944775,
  "type": "tool",
  "agent": "builder",
  "name": "run_check",
  "ok": true,
  "check": "typecheck",
  "passed": true,
  "seq": 18
 },
 {
  "at": 1797185945576,
  "type": "usage",
  "agent": "builder",
  "tokens": {
   "input": 5000,
   "output": 1000
  },
  "seq": 19
 },
 {
  "at": 1797185945576,
  "type": "tool",
  "agent": "builder",
  "name": "finish",
  "ok": true,
  "seq": 20
 },
 {
  "at": 1797185945576,
  "type": "agent-end",
  "agent": "builder",
  "iteration": 1,
  "stop": "finished",
  "turns": 3,
  "summary": "Naive implementation.",
  "seq": 21
 },
 {
  "at": 1797185945578,
  "type": "files",
  "stage": "src",
  "iteration": 1,
  "paths": [
   "src/index.ts"
  ],
  "seq": 22
 },
 {
  "at": 1797185946385,
  "type": "verify",
  "iteration": 1,
  "summary": {
   "results": [
    {
     "id": "US1-AS1",
     "status": "passed",
     "tests": [
      {
       "name": "US1-AS1: behaves as specified",
       "status": "passed"
      }
     ],
     "failures": []
    },
    {
     "id": "US1-AS2",
     "status": "failed",
     "tests": [
      {
       "name": "US1-AS2: behaves as specified",
       "status": "failed"
      }
     ],
     "failures": [
      "AssertionError: expected 'a------b!' to be 'a-b' // Object.is equality"
     ]
    },
    {
     "id": "US1-AS3",
     "status": "passed",
     "tests": [
      {
       "name": "US1-AS3: behaves as specified",
       "status": "passed"
      }
     ],
     "failures": []
    }
   ],
   "passed": 2,
   "total": 3,
   "allPassed": false
  },
  "seq": 23
 },
 {
  "at": 1797185946386,
  "type": "agent-start",
  "agent": "builder",
  "iteration": 2,
  "seq": 24
 },
 {
  "at": 1797185947185,
  "type": "usage",
  "agent": "builder",
  "tokens": {
   "input": 6000,
   "output": 1200
  },
  "seq": 25
 },
 {
  "at": 1797185947186,
  "type": "tool",
  "agent": "builder",
  "name": "write_file",
  "ok": true,
  "path": "src/index.ts",
  "seq": 26
 },
 {
  "at": 1797185947987,
  "type": "usage",
  "agent": "builder",
  "tokens": {
   "input": 7000,
   "output": 1400
  },
  "seq": 27
 },
 {
  "at": 1797185947987,
  "type": "tool",
  "agent": "builder",
  "name": "finish",
  "ok": true,
  "seq": 28
 },
 {
  "at": 1797185947987,
  "type": "agent-end",
  "agent": "builder",
  "iteration": 2,
  "stop": "finished",
  "turns": 2,
  "summary": "Collapse runs of separators and trim dashes.",
  "seq": 29
 },
 {
  "at": 1797185947989,
  "type": "files",
  "stage": "src",
  "iteration": 2,
  "paths": [
   "src/index.ts"
  ],
  "seq": 30
 },
 {
  "at": 1797185948767,
  "type": "verify",
  "iteration": 2,
  "summary": {
   "results": [
    {
     "id": "US1-AS1",
     "status": "passed",
     "tests": [
      {
       "name": "US1-AS1: behaves as specified",
       "status": "passed"
      }
     ],
     "failures": []
    },
    {
     "id": "US1-AS2",
     "status": "passed",
     "tests": [
      {
       "name": "US1-AS2: behaves as specified",
       "status": "passed"
      }
     ],
     "failures": []
    },
    {
     "id": "US1-AS3",
     "status": "passed",
     "tests": [
      {
       "name": "US1-AS3: behaves as specified",
       "status": "passed"
      }
     ],
     "failures": []
    }
   ],
   "passed": 3,
   "total": 3,
   "allPassed": true
  },
  "seq": 31
 },
 {
  "at": 1797185948767,
  "type": "run-end",
  "status": "passed",
  "iterations": 2,
  "tokens": {
   "input": 7000,
   "output": 1400
  },
  "seq": 32
 }
];
