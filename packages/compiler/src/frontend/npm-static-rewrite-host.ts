/** Filesystem resolution for CommonJS rewrites with an explicitly owned parser. */
import { dirname, join, resolve as resolvePath } from "node:path";
import { cjsLexedExportsOfFile, cjsVisibleNames } from "./cjs-syntax.js";
import type { Ts7SourceParser } from "./ts7/source-parser.js";
import type { SourceFile } from "./ts7/ast-types.js";
import * as ts from "./ts7/syntax.js";
import {
  isVirtualSource,
  trackedDirectoryExists,
  trackedFileExists,
  trackedReadFile,
} from "./input-tracker.js";
import { resolveExports } from "./resolve.js";
import { applyPreferredConditions, SCRIPTC_CONDITION } from "./scriptc-condition.js";
import { packageNameOfSpecifier } from "./workspace-registry.js";
import { isBundlerCjsCandidate, rewriteBundlerCjsSyntax } from "./npm-static-rewrite-syntax.js";
import { lowerBundledEsmInits } from "./npm-static-bundled-esm.js";

// The scriptc condition leads, as in every world scriptc resolves: the
// module whose shape this probes is the one the program compiles.
const NODE_REQUIRE_CONDITIONS = new Set(["require", "node", "default", SCRIPTC_CONDITION]);

/** Node's file-first CJS probes over an ABSOLUTE base (the dist-tree
 * subset: exact, .js/.cjs, /index.js, package.json "main" for
 * directories). */
function resolveCjsBase(base: string): string | null {
  const candidates = [base, `${base}.js`, `${base}.cjs`];
  for (const c of candidates) {
    if (trackedFileExists(c) && /\.(js|cjs)$/.test(c)) return c;
  }
  try {
    if (trackedDirectoryExists(base)) {
      const pkgPath = resolvePath(base, "package.json");
      const pkgText = trackedReadFile(pkgPath);
      if (pkgText !== null) {
        const main = (JSON.parse(pkgText) as { main?: unknown }).main;
        if (typeof main === "string") {
          const m = resolvePath(base, main);
          for (const c of [m, `${m}.js`, `${m}.cjs`, resolvePath(m, "index.js")]) {
            if (trackedFileExists(c) && /\.(js|cjs)$/.test(c)) return c;
          }
        }
      }
      const idx = resolvePath(base, "index.js");
      if (trackedFileExists(idx)) return idx;
    }
  } catch {
    /* unresolved */
  }
  return null;
}

/** Resolves a RELATIVE CJS require target (resolveCjsBase over the
 * importer-anchored path). Bare specifiers answer null — their names ride
 * the spread entry and the program resolver. */
function resolveRelativeCjs(fromFile: string, spec: string): string | null {
  if (!spec.startsWith("./") && !spec.startsWith("../")) return null;
  return resolveCjsBase(resolvePath(dirname(fromFile), spec));
}

/** Resolves a BARE require target the way Node's CJS resolution would (the
 * __toESM default-shape probe's subset): node_modules/<name> walked up from
 * the requiring file, "exports" honored with the require condition, then
 * main/index. Best-effort — null keeps the caller conservative. */
function resolveBareRequireCjs(fromFile: string, spec: string): string | null {
  if (spec.startsWith("#") || spec.startsWith("node:")) return null;
  const parts = spec.split("/");
  const name = packageNameOfSpecifier(spec);
  const subparts = spec.startsWith("@") ? parts.slice(2) : parts.slice(1);
  const subpath = subparts.length > 0 ? `./${subparts.join("/")}` : ".";
  for (let dir = dirname(fromFile); ;) {
    const pkgDir = join(dir, "node_modules", name);
    try {
      if (trackedDirectoryExists(pkgDir)) {
        const pkgPath = join(pkgDir, "package.json");
        let exports: unknown;
        try {
          const pkgText = trackedReadFile(pkgPath);
          const pkg = pkgText === null ? null : (JSON.parse(pkgText) as Record<string, unknown>);
          if (pkg !== null) applyPreferredConditions(pkg);
          exports = pkg?.exports;
        } catch {
          return null;
        }
        if (exports !== undefined) {
          const target = resolveExports(exports, subpath, NODE_REQUIRE_CONDITIONS);
          return target === null ? null : resolveCjsBase(join(pkgDir, target));
        }
        return resolveCjsBase(subpath === "." ? pkgDir : join(pkgDir, subpath));
      }
    } catch {
      return null;
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** Whether `require(spec)` from `fromFile` answers an object whose
 * `__esModule` is TRUTHY at runtime under Node — the branch esbuild's
 * __toESM takes to decide what `default` binds. True for the transpiled-ESM
 * stamps (the lexer-visible `exports.__esModule =` / defineProperty forms,
 * esbuild's own `module.exports = __toCommonJS(…)` where the stamp hides
 * from the lexer inside the helper) and for real ES-module targets
 * (require(esm) marks the namespace for interop); `module.exports =
 * require(…)` forwarding chains follow. False (the CJS answer: `default`
 * IS module.exports) everywhere else, unresolvable targets included —
 * their require throws before `default` matters. */
function requireTargetEsModuleStamped(
  parser: Ts7SourceParser,
  fromFile: string,
  spec: string,
  depth = 0,
): boolean {
  if (depth > 8) return false;
  const file =
    spec.startsWith("./") || spec.startsWith("../") || spec.startsWith("/")
      ? resolveCjsBase(spec.startsWith("/") ? spec : resolvePath(dirname(fromFile), spec))
      : resolveBareRequireCjs(fromFile, spec);
  if (file === null) return false;
  if (file.endsWith(".mjs")) return true;
  if (file.endsWith(".json")) return false;
  if (file.endsWith(".js")) {
    // the nearest package.json "type" decides the .js format
    for (let dir = dirname(file); ;) {
      const pkgPath = join(dir, "package.json");
      const pkgText = trackedReadFile(pkgPath);
      if (pkgText !== null) {
        try {
          if ((JSON.parse(pkgText) as { type?: unknown }).type === "module") return true;
        } catch {
          /* unreadable — treat as CJS */
        }
        break;
      }
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  const src = trackedReadFile(file);
  if (src === null) return false;
  try {
    if (cjsLexedExportsOfFile(parser.parse(file, src, "js")).exports.has("__esModule")) return true;
  } catch {
    /* unlexable — keep probing */
  }
  if (/__toCommonJS\d*\(/.test(src)) return true;
  const fwd = /module\.exports\s*=\s*require\(\s*["']([^"']+)["']\s*\)/.exec(src);
  if (fwd !== null) return requireTargetEsModuleStamped(parser, file, fwd[1]!, depth + 1);
  return false;
}

/** The Node-visible named-export set of a star-re-export TARGET file:
 * its recursive lexer-visible names (relative edges only — exactly what
 * the emitted member entries must enumerate). */
/** Whether the file is an ES module: an import or export declaration, an
 * export assignment, or an export modifier on any other statement. */
function hasEsmSyntax(sf: SourceFile): boolean {
  for (const stmt of sf.statements.nodes) {
    if (ts.isImportDeclaration(stmt) || ts.isExportDeclaration(stmt)) return true;
    if (stmt.kind === ts.SyntaxKind.ExportAssignment) return true;
    if (ts.getModifiers(stmt)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword))
      return true;
  }
  return false;
}

/** Whether the node names the export object itself — `exports`,
 * `module.exports`, or a member of either (through property or element
 * access, without optional chaining). Writes, defineProperty calls and
 * copies through it mutate the object a star re-export reads. */
function rootedAtExportsObject(expr: ts.Expression): boolean {
  let cur: ts.Expression = expr;
  for (;;) {
    if (ts.isIdentifier(cur)) return cur.text === "exports";
    if (ts.isPropertyAccessExpression(cur)) {
      if (
        !cur.questionDotToken &&
        ts.isIdentifier(cur.expression) &&
        cur.expression.text === "module" &&
        ts.isIdentifier(cur.name) &&
        cur.name.text === "exports"
      )
        return true;
      cur = cur.expression;
      continue;
    }
    if (ts.isElementAccessExpression(cur)) {
      cur = cur.expression;
      continue;
    }
    return false;
  }
}

/** The last helper name of a callee (`__export`, `__reExport2`, …), or
 * null when the callee is not an identifier or member chain. */
function calleeBaseName(expr: ts.Expression): string | null {
  if (ts.isIdentifier(expr)) return expr.text;
  if (ts.isPropertyAccessExpression(expr) && ts.isIdentifier(expr.name)) return expr.name.text;
  return null;
}

/** esbuild's dead `0 && (module.exports = {...})` annotation: never
 * executed, so it neither installs nor mutates the export object. */
function isDeadAnnotation(node: ts.Node): boolean {
  let cur: ts.Node = node;
  while (cur.parent !== undefined && ts.isParenthesizedExpression(cur.parent)) cur = cur.parent;
  const parent = cur.parent;
  return (
    parent !== undefined &&
    ts.isBinaryExpression(parent) &&
    parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
    parent.right === cur &&
    ts.isNumericLiteral(parent.left) &&
    parent.left.text === "0"
  );
}

/** The value the module's KEPT whole-export assignment installs (the last
 * top-level `module.exports = …`, declaration and chain spellings
 * included), or null when it has none. */
function keptWholeExportOf(sf: SourceFile): ts.Expression | null {
  const wholeExportOf = (init: ts.Expression): ts.Expression | null => {
    let e: ts.Expression = init;
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    let value: ts.Expression | null = null;
    for (;;) {
      if (!ts.isBinaryExpression(e) || e.operatorToken.kind !== ts.SyntaxKind.EqualsToken) break;
      if (
        ts.isPropertyAccessExpression(e.left) &&
        !e.left.questionDotToken &&
        ts.isIdentifier(e.left.expression) &&
        e.left.expression.text === "module" &&
        ts.isIdentifier(e.left.name) &&
        e.left.name.text === "exports"
      ) {
        value = e.right;
      }
      e = e.right;
      while (ts.isParenthesizedExpression(e)) e = e.expression;
    }
    return value;
  };
  let kept: ts.Expression | null = null;
  for (const stmt of sf.statements.nodes) {
    const init = ts.isExpressionStatement(stmt)
      ? stmt.expression
      : ts.isVariableStatement(stmt)
        ? stmt.declarationList.declarations.nodes[0]?.initializer
        : undefined;
    if (init === undefined) continue;
    const value = wholeExportOf(init);
    if (value !== null) kept = value;
  }
  return kept;
}

/** True when the identifier names a top-level `var T = {}` table that
 * nothing else in the file uses: its only occurrences are the declaration
 * and the install value, so no helper, write or copy can fill it. */
function localEmptyTable(sf: SourceFile, name: string): boolean {
  let occurrences = 0;
  let declaredEmpty = false;
  ts.walkPreorder(sf, (node) => {
    if (!ts.isIdentifier(node) || node.text !== name) return undefined;
    occurrences++;
    const decl = node.parent;
    if (
      ts.isVariableDeclaration(decl) &&
      decl.name === node &&
      decl.initializer !== undefined &&
      ts.isObjectLiteralExpression(
        ts.isParenthesizedExpression(decl.initializer)
          ? decl.initializer.expression
          : decl.initializer,
      )
    ) {
      const init = decl.initializer;
      const literal = ts.isParenthesizedExpression(init) ? init.expression : init;
      if (ts.isObjectLiteralExpression(literal) && literal.properties.nodes.length === 0)
        declaredEmpty = true;
    }
    return undefined;
  });
  return declaredEmpty && occurrences === 2;
}

/** True when the value a whole export installs provably carries no own
 * enumerable keys: an empty object literal, a `var T = {}` name (bare or
 * through esbuild's `__toCommonJS(T)`), or a `require()` of a module that
 * is itself provably empty. */
function emptyExportValue(
  parser: Ts7SourceParser,
  file: string,
  sf: SourceFile,
  value: ts.Expression,
  seen: Set<string>,
): boolean {
  let e: ts.Expression = value;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (ts.isObjectLiteralExpression(e)) return e.properties.nodes.length === 0;
  if (ts.isIdentifier(e)) return localEmptyTable(sf, e.text);
  if (
    ts.isCallExpression(e) &&
    e.arguments.nodes.length === 1 &&
    /^__toCommonJS\d*$/.test(calleeBaseName(e.expression) ?? "")
  ) {
    let arg: ts.Expression = e.arguments.nodes[0]!;
    while (ts.isParenthesizedExpression(arg)) arg = arg.expression;
    return ts.isIdentifier(arg) && localEmptyTable(sf, arg.text);
  }
  if (
    ts.isCallExpression(e) &&
    e.arguments.nodes.length === 1 &&
    calleeBaseName(e.expression) === "require" &&
    ts.isStringLiteral(e.arguments.nodes[0]!)
  ) {
    const target = resolveRelativeCjs(file, (e.arguments.nodes[0] as ts.StringLiteral).text);
    return target !== null && provablyEmpty(parser, target, seen);
  }
  return false;
}

/** Whether a resolved star target provably exports nothing: it carries no
 * ES-module export syntax and its runtime export object provably has no
 * own keys — it never writes `module.exports`/`exports` at all, or installs
 * an empty table nothing fills. Anything else answers false: Node's star
 * copy reads the running object, so a member the lexer cannot name
 * (`module.exports = { enforceAuth: "strict" }` — the scanner stops at the
 * string value) would still be copied, and guessing "empty" drops it.
 * Anything unprobed (a bare package, a JSON or non-JavaScript target, an
 * unresolved specifier) also answers false. */
function provablyEmpty(parser: Ts7SourceParser, file: string, seen: Set<string>): boolean {
  if (seen.has(file)) return true;
  seen.add(file);
  if (!/\.(c|m)?js$/.test(file)) return false;
  const source = trackedReadFile(file);
  if (source === null) return false;
  const sf = parser.parse(file, source, "js");
  // An ES module's exports are not the CommonJS star's to copy. The
  // parser answers, so compact forms (`export{a}`, `export*from"x"`, a
  // minified `export default`) count too.
  if (hasEsmSyntax(sf)) return false;
  const kept = keptWholeExportOf(sf);
  let writesExports = false;
  ts.walkPreorder(sf, (node) => {
    if (writesExports) return "stop";
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
      rootedAtExportsObject(node.left) &&
      !isDeadAnnotation(node)
    ) {
      // The kept whole-export assignment replaces the object and is
      // classified by its value below; every other write (a member export,
      // a rebinding, an earlier whole export) attaches runtime keys.
      writesExports = !(
        ts.isPropertyAccessExpression(node.left) &&
        !node.left.questionDotToken &&
        ts.isIdentifier(node.left.expression) &&
        node.left.expression.text === "module" &&
        ts.isIdentifier(node.left.name) &&
        node.left.name.text === "exports" &&
        kept !== null &&
        node.right === kept
      );
      return undefined;
    }
    if (ts.isCallExpression(node)) {
      if (/^__(export|exportStar|reExport)\d*$/.test(calleeBaseName(node.expression) ?? "")) {
        writesExports = true;
        return "stop";
      }
      const callee = calleeBaseName(node.expression);
      if (
        (callee === "defineProperty" || callee === "defineProperties" || callee === "assign") &&
        ts.isPropertyAccessExpression(node.expression) &&
        ts.isIdentifier(node.expression.expression) &&
        node.expression.expression.text === "Object" &&
        node.arguments.nodes.length > 0 &&
        rootedAtExportsObject(node.arguments.nodes[0]!)
      ) {
        writesExports = true;
        return "stop";
      }
    }
    return undefined;
  });
  if (writesExports) return false;
  return kept === null || emptyExportValue(parser, file, sf, kept, seen);
}

function starTargetNames(parser: Ts7SourceParser, file: string): Set<string> {
  try {
    return cjsVisibleNames(
      file,
      (f) => {
        const source = trackedReadFile(f);
        if (source === null) throw new Error(`cannot read ${f}`);
        return cjsLexedExportsOfFile(parser.parse(f, source, "js"));
      },
      (from, spec) => resolveRelativeCjs(from, spec),
    );
  } catch {
    return new Set();
  }
}

export function lowerEsmInitsWithParser(
  parser: Ts7SourceParser,
  source: string,
  filePath: string,
): string | { degrade: string } | null {
  if (!source.includes("__esm")) return null;
  return lowerBundledEsmInits(parser.parse(filePath, source, "js"), filePath, {
    requireTargetEsModuleStamped: (from, spec) => requireTargetEsModuleStamped(parser, from, spec),
  });
}

export function rewriteBundlerCjsWithParser(
  parser: Ts7SourceParser,
  source: string,
  filePath: string,
  liveExportTable?: (filePath: string) => void,
  lexerVisibleNames?: (filePath: string, names: readonly string[]) => void,
): string | { degrade: string } | null {
  if (!isBundlerCjsCandidate(source)) return null;
  return rewriteBundlerCjsSyntax(parser.parse(filePath, source, "js"), filePath, {
    liveExportTable,
    lexerVisibleNames,
    requireOnly: isVirtualSource,
    requireTargetEsModuleStamped: (from, spec) => requireTargetEsModuleStamped(parser, from, spec),
    starTargetProvablyEmpty: (from, spec) => {
      const target = resolveRelativeCjs(from, spec);
      return target !== null && provablyEmpty(parser, target, new Set<string>());
    },
    starTargetNames: (from, spec) => {
      const target = resolveRelativeCjs(from, spec);
      return target === null ? new Set<string>() : starTargetNames(parser, target);
    },
  });
}
