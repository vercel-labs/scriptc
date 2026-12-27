#!/usr/bin/env node
// Prints the marked CHANGELOG.md range, the GitHub release body. The range
// must hold exactly the version in packages/cli/package.json: a marker pair
// left around an older entry would publish two releases as one, so this
// fails instead of extracting them.
//
// usage: release-notes.mjs [repository root]
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { releaseNotes, releaseNotesProblem } from "./release-preflight.mjs";

const root = process.argv[2] ?? process.cwd();
const version = JSON.parse(readFileSync(join(root, "packages/cli/package.json"), "utf8")).version;
const changelog = readFileSync(join(root, "CHANGELOG.md"), "utf8");
const problem = releaseNotesProblem(changelog, version);
if (problem !== null) {
  console.error(`::error::${problem}`);
  process.exit(1);
}
process.stdout.write(`${releaseNotes(changelog)}\n`);
