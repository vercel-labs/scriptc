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
import { parse } from "yaml";

const root = fileURLToPath(new URL("..", import.meta.url));

/** Workflows that upload a release, publish to npm, or build a package a
 * release ships. release-dry-run.yml is a rehearsal and does not publish. */
export const PUBLISHING_WORKFLOWS = [
  "release.yml",
  "release-build.yml",
  "prerelease-darwin-arm64.yml",
  "llvm-dist.yml",
];

const UNKNOWN = Symbol("unknown");

/** Explicit exceptions to fail-closed checks, each with the reason it is safe
 * in a publishing job. Keys are "<action> <input>" for cache-like inputs and
 * the full specifier for a remote reusable workflow. */
export const CACHE_INPUT_ALLOWLIST = new Map([]);
export const REMOTE_WORKFLOW_ALLOWLIST = new Map([]);

/** A tiny evaluator for the boolean subset of GitHub expressions the cache
 * guards use: inputs, true/false, string literals, ==, !=, &&, ||, ! and
 * parentheses. Anything else is unknown, and an unknown value never counts
 * as gating. */
export function evaluate(expression, inputs, eventName = undefined) {
  if (typeof expression === "boolean") return expression;
  if (typeof expression !== "string") return UNKNOWN;
  let text = expression.trim();
  if (text.startsWith("${{") && text.endsWith("}}")) text = text.slice(3, -2).trim();
  const tokens = [];
  const pattern = /\s*([A-Za-z_][A-Za-z0-9_.-]*|'[^']*'|"[^"]*"|\(|\)|,|!=|==|&&|\|\||!)/y;
  let at = 0;
  while (at < text.length) {
    if (/^\s*$/.test(text.slice(at))) break;
    pattern.lastIndex = at;
    const match = pattern.exec(text);
    if (match === null) return UNKNOWN;
    tokens.push(match[1]);
    at = pattern.lastIndex;
  }
  let index = 0;
  const fail = () => {
    throw new Error("unparseable");
  };
  const value = (token) => {
    if (token === "true") return true;
    if (token === "false") return false;
    if (/^'.*'$|^".*"$/.test(token)) return token.slice(1, -1);
    if (token.startsWith("inputs.")) {
      const name = token.slice("inputs.".length);
      // A missing input is null in GitHub expressions, not unknown: the
      // cache:false check must tell an absent input from a false one.
      return name in inputs ? inputs[name] : null;
    }
    if (token === "github.event_name" && eventName !== undefined) return eventName;
    // Other identifiers (steps, needs, github, ...) are not part of the
    // boolean subset this evaluator decides; they stay unknown.
    return UNKNOWN;
  };
  const truthy = (v) =>
    v !== UNKNOWN && v !== false && v !== undefined && v !== null && v !== "" && v !== 0;
  const equal = (a, b) =>
    a === UNKNOWN || b === UNKNOWN ? UNKNOWN : typeof a === typeof b ? a === b : false;
  const primary = () => {
    const token = tokens[index++];
    if (token === "!") {
      const operand = primary();
      return operand === UNKNOWN ? UNKNOWN : !truthy(operand);
    }
    if (token === "(") {
      const inner = or();
      if (tokens[index++] !== ")") fail();
      return inner;
    }
    if (token === "format" && tokens[index] === "(") {
      index++;
      const args = [];
      if (tokens[index] !== ")") {
        for (;;) {
          args.push(or());
          if (tokens[index] === ",") {
            index++;
            continue;
          }
          break;
        }
      }
      if (tokens[index++] !== ")") fail();
      const template = typeof args[0] === "string" ? args[0] : "";
      return template.replace(/\{(\d+)\}/g, (_, at) => {
        const value = args[Number(at) + 1];
        return value === null || value === undefined || value === UNKNOWN ? "" : String(value);
      });
    }
    const result = value(token);
    // Any other function call is not part of the boolean subset; consume its
    // arguments and stay unknown.
    if (tokens[index] === "(") {
      let depth = 0;
      for (; index < tokens.length; index++) {
        if (tokens[index] === "(") depth++;
        else if (tokens[index] === ")" && --depth === 0) {
          index++;
          break;
        }
      }
      return UNKNOWN;
    }
    return result;
  };
  const equality = () => {
    let left = primary();
    for (;;) {
      const operator = tokens[index];
      if (operator !== "!=" && operator !== "==") return left;
      index++;
      const right = primary();
      const same = equal(left, right);
      left = same === UNKNOWN ? UNKNOWN : operator === "==" ? same : !same;
    }
  };
  const and = () => {
    let left = equality();
    while (tokens[index] === "&&") {
      index++;
      const right = equality();
      left =
        left === false || right === false
          ? false
          : left === true && right === true
            ? true
            : UNKNOWN;
    }
    return left;
  };
  const or = () => {
    let left = and();
    while (tokens[index] === "||") {
      index++;
      const right = and();
      left =
        left === true || right === true
          ? true
          : left === false && right === false
            ? false
            : UNKNOWN;
    }
    return left;
  };
  try {
    const result = or();
    return index === tokens.length ? result : UNKNOWN;
  } catch {
    return UNKNOWN;
  }
}

/** A step that restores or saves a cache, or a third-party action whose
 * inputs ask it to cache. */
function cacheStep(step) {
  if (typeof step?.uses !== "string") return null;
  const action = step.uses.split("@", 1)[0];
  if (action.startsWith("actions/cache"))
    return { kind: "cache-action", label: "uses " + step.uses };
  // A local action is followed and its own cache steps checked; its cache:
  // input is a propagation, not a cache use.
  if (action.startsWith("./")) return null;
  if (!step.with || typeof step.with !== "object") return null;
  const cacheInputs = Object.entries(step.with).filter(([name]) => /cache/i.test(name));
  if (cacheInputs.length === 0) return null;
  if (!action.startsWith("actions/") && !action.startsWith("./")) {
    // A third-party action owns whatever the cache input does; it cannot be
    // verified from this repository, so any non-allowlisted cache-like input
    // fails closed regardless of its value.
    const allowed = cacheInputs.every(([name]) => CACHE_INPUT_ALLOWLIST.has(`${action} ${name}`));
    if (allowed) return null;
    return {
      kind: "third-party",
      label: `${action} ${cacheInputs[0][0]}: ${String(cacheInputs[0][1])}`,
    };
  }
  const enabled = cacheInputs.filter(([, value]) => value !== false && value !== "false");
  if (enabled.length === 0) return null;
  return { kind: "first-party", label: `${action} ${enabled[0][0]}: ${String(enabled[0][1])}` };
}

/** Whether the step is provably skipped when inputs.cache is false. */
function gated(step, inputs, specs, eventName) {
  // A gate that names an input the action or workflow does not declare can
  // never be trusted: the caller's value lands somewhere else.
  if (!Object.hasOwn(specs, "cache")) return false;
  const cacheType = specs.cache.type;
  return evaluate(step.if, { ...inputs, cache: coerce(false, cacheType) }, eventName) === false;
}

function isActionTarget(path) {
  return /[\\/]action\.ya?ml$/.test(path);
}

function localTarget(specifier, base) {
  if (specifier.startsWith("./.github/workflows/"))
    return join(base, ".github/workflows", specifier.slice("./.github/workflows/".length));
  if (specifier.startsWith("./.github/actions/")) {
    const directory = join(base, ".github/actions", specifier.slice("./.github/actions/".length));
    for (const name of ["action.yml", "action.yaml"]) {
      const path = join(directory, name);
      if (existsSync(path)) return path;
    }
    return join(directory, "action.yml");
  }
  return null;
}

/** Input declarations: composite action inputs are strings; a workflow_call
 * input has its declared type. Defaults are coerced the same way a caller's
 * value is. */
function inputSpecs(document, isAction) {
  const declared = isAction
    ? (document?.inputs ?? {})
    : (document?.on?.workflow_call?.inputs ?? {});
  const specs = {};
  for (const [name, value] of Object.entries(declared)) {
    specs[name] = {
      type: isAction ? "string" : (value?.type ?? "string"),
      default: value?.default,
    };
  }
  return specs;
}

function coerce(value, type) {
  if (value === UNKNOWN) return UNKNOWN;
  if (type === "boolean")
    return typeof value === "boolean" ? value : String(value).toLowerCase() === "true";
  if (type === "number") return Number(value);
  if (value === undefined) return UNKNOWN;
  return String(value);
}

function defaultInputs(specs) {
  const inputs = {};
  for (const [name, spec] of Object.entries(specs)) {
    const value = coerce(spec.default, spec.type);
    if (value !== UNKNOWN) inputs[name] = value;
  }
  return inputs;
}

/** Resolve a `with:` mapping against the current inputs. Expressions that are
 * not literals or inputs are unknown. */
function passedInputs(withs, inputs) {
  const passed = {};
  for (const [name, raw] of Object.entries(withs ?? {})) {
    if (typeof raw !== "string" || !raw.includes("${{")) {
      passed[name] = raw;
      continue;
    }
    const expression = raw
      .trim()
      .replace(/^\$\{\{/, "")
      .replace(/\}\}$/, "")
      .trim();
    const evaluated = evaluate(expression, inputs);
    if (evaluated !== UNKNOWN) passed[name] = evaluated;
  }
  return passed;
}

export function checkPublishingCaches(base = root, workflows = PUBLISHING_WORKFLOWS) {
  const failures = [];
  const parsed = new Map();
  const hasCache = new Map();

  const read = (path) => {
    if (!parsed.has(path)) parsed.set(path, parse(readFileSync(path, "utf8")));
    return parsed.get(path);
  };
  const parseFailures = new Set();
  const reportParse = (path, error) => {
    if (parseFailures.has(path)) return;
    parseFailures.add(path);
    const label = path.startsWith(base) ? path.slice(base.length + 1) : path;
    failures.push(`${label} is not valid YAML: ${error.message}`);
  };
  const isAction = (path) => /[\\/]action\.ya?ml$/.test(path);

  function documentHasCache(path, visiting = new Set()) {
    if (hasCache.has(path)) return hasCache.get(path);
    if (visiting.has(path)) return false;
    visiting.add(path);
    let document;
    try {
      document = read(path);
    } catch (error) {
      // Any malformed file on the reach fails the guard, even one behind a
      // target that does not itself carry a cache.
      reportParse(path, error);
      hasCache.set(path, true);
      visiting.delete(path);
      return true;
    }
    const action = isAction(path);
    const steps = action
      ? (document?.runs?.steps ?? [])
      : Object.values(document?.jobs ?? {}).flatMap((job) => job?.steps ?? []);
    let found = steps.some((step) => cacheStep(step) !== null);
    const uses = action
      ? steps.map((step) => step?.uses)
      : [
          ...steps.map((step) => step?.uses),
          ...Object.values(document?.jobs ?? {}).map((job) => job?.uses),
        ];
    for (const specifier of uses) {
      if (typeof specifier !== "string" || !specifier.startsWith("./.github/")) continue;
      const target = localTarget(specifier, base);
      if (target !== null && existsSync(target) && documentHasCache(target, visiting)) found = true;
    }
    visiting.delete(path);
    hasCache.set(path, found);
    return found;
  }

  const visited = new Set();
  function visit(path, label, inputs, rootLevel = false, eventName = undefined) {
    const key = `${path}\0${JSON.stringify(inputs)}`;
    if (visited.has(key)) return;
    visited.add(key);
    if (!existsSync(path)) {
      failures.push(`missing ${label}`);
      return;
    }
    let document;
    try {
      document = read(path);
    } catch (error) {
      failures.push(`${label} is not valid YAML: ${error.message}`);
      return;
    }
    const action = isAction(path);
    const specs = inputSpecs(document, action);
    const context = { ...defaultInputs(specs), ...inputs };
    const steps = action
      ? (document?.runs?.steps ?? [])
      : Object.values(document?.jobs ?? {}).flatMap((job) => job?.steps ?? []);
    for (const step of steps) {
      const cache = cacheStep(step);
      if (cache !== null) {
        if (cache.kind === "third-party")
          failures.push(`${label} uses a third-party cache input (${cache.label})`);
        else if (rootLevel) failures.push(`${label} has a cache step (${cache.label})`);
        else if (!gated(step, context, specs, eventName))
          failures.push(`${label} has an ungated cache step (${cache.label})`);
      }
      if (typeof step?.uses !== "string" || !step.uses.startsWith("./.github/")) continue;
      const target = localTarget(step.uses, base);
      if (target === null || !existsSync(target)) continue;
      let targetDocument;
      try {
        targetDocument = read(target);
      } catch (error) {
        reportParse(target, error);
        continue;
      }
      if (documentHasCache(target)) {
        const targetSpecs = inputSpecs(targetDocument, isActionTarget(target));
        const passed = passedInputs(step.with, context, targetSpecs);
        // A target that declares a cache input only disables its caches when
        // this call passes false; one that does not gates them for every run.
        if (
          Object.hasOwn(targetSpecs, "cache") &&
          passed.cache !== false &&
          passed.cache !== "false"
        )
          failures.push(`${label} reaches a cache through ${step.uses} without cache: false`);
        visit(target, step.uses.replace(/^\.\//, ""), passed, false, eventName);
      }
    }
    if (!action) {
      for (const [name, job] of Object.entries(document?.jobs ?? {})) {
        if (typeof job?.uses !== "string") continue;
        if (!job.uses.startsWith("./.github/")) {
          // A remote reusable workflow cannot be scanned here.
          if (!REMOTE_WORKFLOW_ALLOWLIST.has(job.uses))
            failures.push(
              `${label} job ${name} calls a remote reusable workflow (${job.uses}) that cannot be scanned`,
            );
          continue;
        }
        const target = localTarget(job.uses, base);
        if (target === null || !existsSync(target)) continue;
        let targetDocument;
        try {
          targetDocument = read(target);
        } catch (error) {
          reportParse(target, error);
          continue;
        }
        {
          const targetSpecs = inputSpecs(targetDocument, false);
          const passed = passedInputs(job.with, context, targetSpecs);
          if (
            documentHasCache(target) &&
            Object.hasOwn(targetSpecs, "cache") &&
            passed.cache !== false &&
            passed.cache !== "false"
          )
            failures.push(
              `${label} job ${name} reaches a cache through ${job.uses} without cache: false`,
            );
          // Traverse every local reusable workflow, cache-free or not, so its
          // own remote workflows, third-party cache inputs and caches are
          // checked.
          visit(target, job.uses.replace(/^\.\//, ""), passed, false, eventName);
        }
      }
    }
  }

  for (const name of workflows) visit(join(base, ".github/workflows", name), name, {}, true);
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
