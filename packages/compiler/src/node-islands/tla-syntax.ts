/* The syntax facts the island top-level-await scan needs from one module
 * file: whether it awaits outside every function body, and the static
 * `import`/`export ... from` specifiers it names. The parse comes from the
 * compiler's TypeScript 7 syntax service, the same parser the frontend
 * uses, so the scan runs in the Node-hosted and the self-hosted compiler
 * alike; the file itself is not part of the program. */
import * as ts from "../frontend/ts7/adapter.js";
import type { SourceFile } from "../frontend/ts7/adapter.js";

export interface IslandModuleSyntax {
  /** An `await` or `for await` outside every function body. */
  topLevelAwait: boolean;
  /** The module's static `import`/`export ... from` specifiers, in source
   * order. */
  specifiers: string[];
}

/** The syntax kind for a file name, as the TypeScript parser spells it. */
export function sourceKindOf(file: string): "js" | "jsx" | "ts" | "tsx" {
  if (file.endsWith(".tsx")) return "tsx";
  if (file.endsWith(".jsx")) return "jsx";
  if (/\.(?:[cm]?ts)$/.test(file)) return "ts";
  return "js";
}

/** The scan of a parsed module. */
export function scanModuleSyntax(sf: SourceFile): IslandModuleSyntax {
  let topLevelAwait = false;
  ts.walkPreorder(sf, (node) => {
    if (topLevelAwait) return "stop";
    // A function body runs when the function is called, not when the module
    // evaluates; any await inside one is not top-level.
    if (node !== sf && ts.isFunctionLike(node)) return "skip";
    if (
      ts.isAwaitExpression(node) ||
      (ts.isForOfStatement(node) && node.awaitModifier !== undefined)
    ) {
      topLevelAwait = true;
      return "stop";
    }
    return undefined;
  });
  const specifiers: string[] = [];
  for (const statement of sf.statements.nodes) {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue;
    const specifier = statement.moduleSpecifier;
    if (specifier !== undefined && ts.isStringLiteralLike(specifier))
      specifiers.push(specifier.text);
  }
  return { topLevelAwait, specifiers };
}
