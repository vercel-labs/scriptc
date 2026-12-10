#!/usr/bin/env node
/* Fails when a workflow that publishes (or a composite action or reusable
 * workflow it reaches) restores or saves a cache. A workflow_dispatch run on
 * main with an unmerged ref saves its caches under main, so a publishing run
 * could otherwise ship whatever that cache held.
 *
 *   node scripts/check-publishing-caches.mjs
 */
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

/** Workflows that upload a release, publish to npm, or build a package a
 * release ships. release-dry-run.yml is a rehearsal and does not publish. */
export const PUBLISHING_WORKFLOWS = [
  "release.yml",
  "release-build.yml",
  "prerelease-darwin-arm64.yml",
  "llvm-dist.yml",
];

const CACHE_USE = /actions\/cache(?:\/restore|\/save)?@/;
const PNPM_CACHE = /^\s*cache:\s*pnpm\b/m;

function block(lines, index) {
  const indent = lines[index].match(/^\s*/)[0].length;
  const found = [];
  for (let at = index; at < lines.length; at++) {
    if (at > index) {
      const line = lines[at];
      const own = line.match(/^\s*/)[0].length;
      if (/^\s*-\s/.test(line) && own <= indent) break;
      if (/^\S/.test(line)) break;
    }
    found.push(lines[at]);
  }
  return found.join("\n");
}

/** Every cache step in `text` must be guarded by `inputs.cache != 'false'`. */
function gated(text) {
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    if (!CACHE_USE.test(lines[index])) continue;
    const window = lines.slice(Math.max(0, index - 3), index + 4).join("\n");
    if (!window.includes("inputs.cache != 'false'")) return false;
  }
  return true;
}

function targetPath(specifier) {
  if (specifier.startsWith("./.github/workflows/"))
    return join(root, ".github/workflows", specifier.slice("./.github/workflows/".length));
  if (specifier.startsWith("./.github/actions/"))
    return join(
      root,
      ".github/actions",
      specifier.slice("./.github/actions/".length),
      "action.yml",
    );
  return null;
}

export function checkPublishingCaches() {
  const failures = [];
  const visited = new Set();

  function visit(file, path) {
    if (visited.has(file)) return;
    visited.add(file);
    const text = readFileSync(file, "utf8");
    const lines = text.split(/\r?\n/);
    if (CACHE_USE.test(text) || PNPM_CACHE.test(text)) {
      if (!gated(text)) failures.push(`${path} has a cache step that is not gated on inputs.cache`);
    }
    for (let index = 0; index < lines.length; index++) {
      const match = /uses:\s+(\.\/\.github\/(?:workflows|actions)\/[^\s]+)/.exec(lines[index]);
      if (match === null) continue;
      const target = targetPath(match[1]);
      if (target === null || !existsSync(target)) continue;
      const targetText = readFileSync(target, "utf8");
      const targetHasCache = CACHE_USE.test(targetText) || PNPM_CACHE.test(targetText);
      if (!targetHasCache) continue;
      const call = block(lines, index);
      if (!/cache:\s*(?:false|\$\{\{\s*inputs\.cache\s*\}\})/.test(call))
        failures.push(`${path} reaches a cache through ${match[1]} without cache: false`);
      visit(target, match[1].replace(/^\.\//, ""));
    }
  }

  for (const name of PUBLISHING_WORKFLOWS) {
    const file = join(root, ".github/workflows", name);
    if (!existsSync(file)) {
      failures.push(`missing publishing workflow ${name}`);
      continue;
    }
    const text = readFileSync(file, "utf8");
    if (CACHE_USE.test(text)) failures.push(`${name} restores or saves a cache directly`);
    if (PNPM_CACHE.test(text)) failures.push(`${name} restores the pnpm store cache`);
    visit(file, name);
  }
  return failures;
}

if (
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
) {
  const failures = checkPublishingCaches();
  if (failures.length === 0) {
    console.log("publishing workflows do not reach a cache");
  } else {
    for (const failure of failures) console.error(`publishing cache check: ${failure}`);
    process.exit(1);
  }
}
