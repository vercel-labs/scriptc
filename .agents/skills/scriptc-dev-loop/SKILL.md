---
name: scriptc-dev-loop
description: Develop and test a TypeScript or JavaScript program with Node.js while keeping it compilable by scriptc. Use when a project ships an executable or WebAssembly module built with scriptc, or when asked to keep code working under both Node.js and a scriptc build.
metadata:
  internal: true
---

# scriptc development loop

Run and test with `scriptc dev` while you edit. Check static coverage and compare with the native binary before shipping.

- Install `scriptc` as a dev dependency. The command uses the pinned Node.js 24.22.1, downloading it once on first use.
- Run: `scriptc dev app.ts`, or `scriptc dev --watch app.ts` to rerun after edits. Positional arguments after the entry, and everything after `--`, reach the program.
- Test: `scriptc dev test`, optionally with files or `--watch`.
- Check static coverage: `scriptc coverage app.ts`.
- Compare with the native binary: `scriptc dev --compare app.ts`.
- Build to ship: `scriptc build app.ts -o app`.

## Rules

- Node.js decides behavior. A compiled program must do what Node.js does.
- A coverage blocker is work: fix it, or type the value so the operation compiles.
- Do not add a build step to the edit loop.

The full guide is the [Node.js Development Loop](/docs/node-development-loop) page.
