/* The mutable-buffers fact (t262-dc §2.4): a JavaScript source that can
 * change an ArrayBuffer's length or detach it — `new ArrayBuffer(len, {
 * maxByteLength })`, a read of `transfer`, `transferToFixedLength`, `resize`
 * or `grow` on any receiver, or any use of the WebAssembly API (a memory
 * growth detaches every buffer it handed out). The name match is deliberate:
 * the receiver may be a checked-dynamic value, and a false positive costs
 * only the invariant metadata of that one program.
 *
 * The fact sets IrModule.bytesHeadersMutable (the backend drops
 * `!invariant.load` on bytes headers and stops proving lengths across
 * calls) and arms scr_js_buffers's views registry in %main, which is what
 * selects the unit's runtime feature. Programs without it keep their exact
 * IR and runtime objects. */
import {
  STRING,
  VOID,
  type IrExpr,
  type IrFunction,
  type IrStmt,
  type SrcLoc,
} from "../../ir/ir.js";
import * as ts from "../ts7/adapter.js";
import { isJsSourceFile } from "../program.js";
import { ENTRY_NAME, type Lowerer } from "./lowerer.js";
import { isWebAssemblyGlobal } from "./builtins/webassembly.js";

/** Member names whose call can change a buffer's length or detach it. */
export const MUTABLE_BUFFER_MEMBERS: ReadonlySet<string> = new Set([
  "transfer",
  "transferToFixedLength",
  "resize",
  "grow",
]);

/** The fact over the whole program: whether a JavaScript source reads one of
 * the member names (a property read or call, a literal element key, or the
 * left side of an `in`). Every site that lowers under the fact — a typed
 * array's callback helper, the bytes headers' invariance — must see the same
 * answer, whichever order the source spells the mutation and the uses in:
 * the lowering hooks set the fact when they pass, and this scan settles it
 * before the first body lowers. */
export function programMentionsMutableBuffers(lowerer: Lowerer): boolean {
  // The files this lowering walks: the entry and the modules in lowering
  // order, dependencies included. They are the files the hooks below can fire
  // in, so they are the files that decide the fact; a white-box test's stub
  // program answers with the one file it lowered.
  const files = lowerer.moduleOrder.includes(lowerer.entry)
    ? lowerer.moduleOrder
    : [lowerer.entry, ...lowerer.moduleOrder];
  for (const sf of files) {
    // A declaration has no body to lower. The member-name hooks fire on the
    // code that lowers (the JS lane; a TypeScript read arms the fact in its
    // own lowering), while the WebAssembly use below is a value a TypeScript
    // source can name as well. Under-arming would be a silent divergence,
    // and a false positive costs only this program's invariant metadata.
    if (sf.isDeclarationFile) continue;
    const jsSource = isJsSourceFile(sf);
    // The text only decides whether to walk the AST, and a token-equal edit
    // preserves every name the walk reads: carry it without reporting a
    // source read, so comment-only replays stay possible. A white-box test's
    // stand-in answers its own text here and reports no reads.
    const text = ts.carriedSourceText(sf);
    if (
      !text.includes("WebAssembly") &&
      !(
        jsSource &&
        (text.includes("transfer") || text.includes("resize") || text.includes("grow"))
      ) &&
      !text.includes("postMessage") &&
      !text.includes("dlopen")
    )
      continue;
    let found = false;
    let webAssembly = false;
    // A read of the WebAssembly global: every memory it can grow detaches
    // the buffers it handed out, so the program needs the registry armed.
    // The API's own recognition covers the identifier, `globalThis` property
    // and bracket spellings, and casts of the global object. Type positions
    // (`WebAssembly.Memory` annotations) do not count.
    const namesWebAssembly = (node: ts.Node): boolean => {
      let expression: ts.Expression;
      if (ts.isIdentifier(node)) {
        const parent = node.parent;
        if (
          parent !== undefined &&
          (ts.isQualifiedName(parent) ||
            ts.isTypeReferenceNode(parent) ||
            (ts.isPropertyAccessExpression(parent) && parent.name === node))
        )
          return false;
        expression = node;
      } else if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
        expression = node;
      } else {
        return false;
      }
      try {
        return isWebAssemblyGlobal(lowerer, expression);
      } catch {
        return false;
      }
    };
    /* A worker/port postMessage with a transfer list can detach an
     * ArrayBuffer the program hands it. The call's own lowering arms the
     * fact, but that runs in source order: a typed array callback lowered
     * earlier (it is asked for its element reads when its call is lowered)
     * keeps the non-mutable form. The transfer list is visible in the
     * syntax, so settle the fact here, before any body lowers. A list of
     * only MessagePorts, an empty list or no list leaves the unit out; a
     * form this scan cannot prove empty is armed, which costs only this
     * program's invariant metadata. */
    const workerThreadsNames = new Map<string, string>();
    for (const statement of sf.statements.nodes) {
      if (ts.isImportDeclaration(statement)) {
        const specifier = statement.moduleSpecifier;
        if (
          !ts.isStringLiteral(specifier) ||
          (specifier.text !== "node:worker_threads" && specifier.text !== "worker_threads")
        )
          continue;
        const clause = statement.importClause;
        if (clause === undefined) continue;
        if (clause.name !== undefined) workerThreadsNames.set(clause.name.text, "*");
        const bindings = clause.namedBindings;
        if (bindings === undefined) continue;
        if (ts.isNamespaceImport(bindings)) {
          workerThreadsNames.set(bindings.name.text, "*");
          continue;
        }
        for (const element of bindings.elements.nodes)
          workerThreadsNames.set(
            element.name.text,
            element.propertyName?.text ?? element.name.text,
          );
        continue;
      }
      if (!ts.isVariableStatement(statement)) continue;
      for (const declaration of statement.declarationList.declarations.nodes) {
        const initializer = declaration.initializer;
        if (
          initializer === undefined ||
          !ts.isCallExpression(initializer) ||
          !ts.isIdentifier(initializer.expression) ||
          initializer.expression.text !== "require"
        )
          continue;
        const argument = initializer.arguments.nodes[0];
        if (
          initializer.arguments.nodes.length !== 1 ||
          argument === undefined ||
          !ts.isStringLiteralLike(argument) ||
          (argument.text !== "node:worker_threads" && argument.text !== "worker_threads")
        )
          continue;
        if (ts.isIdentifier(declaration.name)) workerThreadsNames.set(declaration.name.text, "*");
        else if (ts.isObjectBindingPattern(declaration.name))
          for (const element of declaration.name.elements.nodes) {
            if (!ts.isBindingElement(element) || !ts.isIdentifier(element.name)) continue;
            const property = element.propertyName;
            workerThreadsNames.set(
              element.name.text,
              property !== undefined && ts.isIdentifier(property)
                ? property.text
                : element.name.text,
            );
          }
      }
    }
    const mayTransfer = (call: ts.CallExpression, listIndex: number): boolean => {
      const list = call.arguments.nodes[listIndex];
      if (list === undefined) return false;
      if (list.kind === ts.SyntaxKind.NullKeyword) return false;
      if (ts.isIdentifier(list) && list.text === "undefined") return false;
      return !(ts.isArrayLiteralExpression(list) && list.elements.nodes.length === 0);
    };
    const transferListIndex = (callee: ts.Expression): number => {
      const skip = (node: ts.Expression): ts.Expression => {
        let current = node;
        while (
          ts.isParenthesizedExpression(current) ||
          ts.isAsExpression(current) ||
          ts.isNonNullExpression(current)
        )
          current = current.expression;
        return current;
      };
      const target = skip(callee);
      const workerThreadsBinding = (node: ts.Expression): string => {
        if (ts.isIdentifier(node)) return workerThreadsNames.get(node.text) ?? "";
        if (
          ts.isCallExpression(node) &&
          ts.isIdentifier(node.expression) &&
          node.expression.text === "require"
        ) {
          const argument = node.arguments.nodes[0];
          if (
            node.arguments.nodes.length === 1 &&
            argument !== undefined &&
            ts.isStringLiteralLike(argument)
          )
            return argument.text === "node:worker_threads" || argument.text === "worker_threads"
              ? "*"
              : "";
        }
        return "";
      };
      if (ts.isIdentifier(target))
        return workerThreadsBinding(target) === "postMessageToThread" ? 2 : -1;
      const name = ts.isPropertyAccessExpression(target)
        ? target.name.text
        : ts.isElementAccessExpression(target) && ts.isStringLiteralLike(target.argumentExpression)
          ? target.argumentExpression.text
          : "";
      const propertyReceiver = ts.isPropertyAccessExpression(target)
        ? target.expression
        : ts.isElementAccessExpression(target) && ts.isStringLiteralLike(target.argumentExpression)
          ? target.expression
          : undefined;
      if (name === "postMessage") return 1;
      if (
        name === "postMessageToThread" &&
        propertyReceiver !== undefined &&
        workerThreadsBinding(propertyReceiver) === "*"
      )
        return 2;
      return -1;
    };
    const visit = (node: ts.Node): void => {
      if (found) return;
      /* A bound postMessage carries its transfer list to the later call, so
       * any `x.postMessage.bind(...)` also links the buffer unit. */
      if (ts.isCallExpression(node)) {
        const listIndex = transferListIndex(node.expression);
        if (listIndex >= 0 && mayTransfer(node, listIndex)) found = true;
        else if (
          ts.isPropertyAccessExpression(node.expression) &&
          node.expression.name.text === "bind" &&
          transferListIndex(node.expression.expression) >= 0
        )
          found = true;
      }
      /* process.dlopen loads an addon that can detach any buffer the
       * program holds a view over, so the call arms the registry the same
       * way a mutation does. The call's own lowering sets the fact, but a
       * typed array read lowered before it keeps the non-mutable form
       * unless this scan settles the fact first. */
      if (!found && ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const access = node.expression;
        if (access.name.text === "dlopen") {
          try {
            if (lowerer.stdlibGlobalMember(access, "process") === "dlopen") found = true;
          } catch {
            /* A stand-in program that cannot resolve the global decides
             * nothing here. */
          }
        }
      }
      if (jsSource) {
        if (ts.isPropertyAccessExpression(node)) {
          // A WRITE to the member (`exports.grow = ...`) is not a buffer
          // mutation and never reaches the read hook either.
          const parent = node.parent;
          const writeTarget =
            parent !== undefined &&
            ((ts.isBinaryExpression(parent) &&
              parent.left.index === node.index &&
              parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
              parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment) ||
              ((ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) &&
                (parent.operator === ts.SyntaxKind.PlusPlusToken ||
                  parent.operator === ts.SyntaxKind.MinusMinusToken)));
          if (!writeTarget && MUTABLE_BUFFER_MEMBERS.has(node.name.text)) found = true;
        } else if (ts.isElementAccessExpression(node)) {
          const key = node.argumentExpression;
          if (ts.isStringLiteralLike(key) && MUTABLE_BUFFER_MEMBERS.has(key.text)) found = true;
        } else if (
          ts.isBinaryExpression(node) &&
          node.operatorToken.kind === ts.SyntaxKind.InKeyword
        ) {
          const key = node.left;
          if (ts.isStringLiteralLike(key) && MUTABLE_BUFFER_MEMBERS.has(key.text)) found = true;
        }
      }
      if (!found && !webAssembly && namesWebAssembly(node)) webAssembly = true;
      if (!found) ts.forEachChild(node, visit);
    };
    visit(sf);
    if (found || webAssembly) return true;
  }
  return false;
}

export function transferArgMayCarryBuffer(
  lowerer: Lowerer,
  transferArg: ts.Expression | undefined,
): boolean {
  if (transferArg === undefined) return false;
  const skip = (node: ts.Expression): ts.Expression => {
    let current = node;
    while (
      ts.isParenthesizedExpression(current) ||
      ts.isAsExpression(current) ||
      ts.isNonNullExpression(current)
    )
      current = current.expression;
    return current;
  };
  const list = skip(transferArg);
  if (list.kind === ts.SyntaxKind.NullKeyword) return false;
  if (ts.isIdentifier(list) && list.text === "undefined") return false;
  if (!ts.isArrayLiteralExpression(list)) return true;
  for (const element of list.elements.nodes) {
    const value = skip(element);
    if (ts.isSpreadElement(value)) return true;
    const symbol = lowerer.typeOf(value)?.getSymbol?.();
    if (symbol === undefined || ts.symbolName(symbol) !== "MessagePort") return true;
  }
  return false;
}

/** Installs the registry arming call at the top of %main; answers whether
 * the program has an entry function to carry it. The fact itself
 * (lowerer.buffersMutable) is complete by the time a program is assembled:
 * every member read and every resizable construction has been lowered. */
export function installMutableBuffersArm(functions: IrFunction[]): boolean {
  const main = functions.find((fn) => fn.name === ENTRY_NAME);
  if (!main) return false;
  main.body.unshift({
    kind: "exprStmt",
    expr: {
      kind: "libCall",
      fn: "arrayBuffer.armMutable",
      args: [],
      type: VOID,
      loc: main.loc,
    },
    loc: main.loc,
  });
  return true;
}

/** Node's ValidateTypedArray at a builtin whose visit or sort is empty for
 * a detached receiver (t262-dc2): `sort`, `toSorted` and the iterator
 * factories (`values`/`keys`/`entries`, a for-of head) throw before they
 * read %TypedArrayLength, so the check cannot hang off a loop bound the way
 * a callback's can. Emitted as the first statement of the lifted helper or
 * the loop block that receives the receiver. Every caller gates on
 * `lowerer.buffersMutable`, so other programs emit nothing at all. */
export function requireLiveBytes(receiver: IrExpr, method: string, loc: SrcLoc): IrStmt {
  return {
    kind: "exprStmt",
    expr: {
      kind: "libCall",
      fn: "bytes.requireLive",
      args: [receiver, { kind: "strLit", value: method, type: STRING, loc }],
      type: VOID,
      loc,
    },
    loc,
  };
}
