/** What a JavaScript source reads for a Node value no lowering has a value
 * for: the one rule of node-values.ts, applied at the read.
 *
 * Every function here is the LAST answer for its spelling. The lowerings
 * that have a real value (the call tables' function values, the interned
 * constructors, the class kinds, the constants) run first; what reaches here
 * is answered from the census of the pinned Node:
 *
 *   - Node does not have it: `undefined` (a property read) or Node's
 *     ReferenceError (a bare identifier).
 *   - Node has a function or class: the refusing function value.
 *   - Node has another value: the handful that are cheap and exact
 *     (`process.debugPort`, `performance.timeOrigin`), else the named
 *     refusal of the read. */
import * as ts from "../ts7/adapter.js";
import { BOOL, DYN, type IrExpr, type IrStmt, type SrcLoc } from "../../ir/ir.js";
import { boolLit, dynUndefinedExpr, numLit, strLit, varRef } from "../../ir/build.js";
import { nodeObjectMemberWriteDiag, nodeValueDiag } from "../../diagnostics/diagnostic.js";
import { isJsSourceFile, isNodeEsmFile, locOf } from "../program.js";
import type { Lowerer } from "./lowerer.js";
import {
  builtinFunctionFenceValue,
  defineRefusingFunction,
  globalFunctionFenceValue,
  locatedFenceMessage,
  refusingFunctionRef,
} from "./builtin-function-fences.js";
import { builtinModuleHasMember, builtinModuleMemberCensus } from "./builtin-module-members.js";
import {
  isTruthinessOnlyRead,
  processDataMemberValue,
  processFunctionMemberValue,
  processHasIpc,
} from "./builtins/process.js";
import {
  perfNodeTimingValue,
  performanceFunctionMemberValue,
  performanceNowMethodValue,
  performanceTimeOrigin,
} from "./builtins/performance.js";
import { NODE_GLOBALS_WITHOUT_NATIVE } from "./host-globals.js";
import { hostGlobalValue } from "./host-global-values.js";
import {
  nodeGlobalKind,
  nodeGlobalObjectReadsRuntimeMembers,
  nodeGlobalObjectMemberKind,
  nodeGlobalObjectMembers,
  nodeModuleMemberKind,
  processMemberNeedsCommonJsMain,
  processMemberNeedsIpc,
  type NodeValueKind,
} from "./node-values.js";
import { builtinFenceHintOf, identifierReadSymbol, stdlibGlobalNameOf } from "./surfaces.js";
import { isGlobalMember, jsGlobalValueByName, storedAt } from "./global-values.js";

/** A bare read of the global `name`, or `globalThis.name`. `property` is
 * the second spelling: a name Node does not define reads undefined there
 * and throws ReferenceError as an identifier. Callers have already answered
 * the names Node does not define that the declarations type
 * (lower-namespaces.ts), so one reaching here is a module binding or a
 * compiler primitive read as a value, which stays refused. */
export function unloweredGlobalValue(
  lowerer: Lowerer,
  name: string,
  node: ts.Node,
  loc: SrcLoc,
): IrExpr {
  const kind = nodeGlobalKind(name);
  if (kind === null) lowerer.noLowering(name, node);
  if (kind.kind === "function") {
    if (NODE_GLOBALS_WITHOUT_NATIVE.has(name)) return hostGlobalValue(lowerer, name, node);
    refuseUnmodeledMember(lowerer, name, node);
    const constructible = constructibleGlobalValue(lowerer, name, loc);
    if (constructible !== null) return constructible;
    return globalFunctionFenceValue(lowerer, name, loc);
  }
  if (kind.type === "undefined") return dynUndefinedExpr(loc);
  // An object the census describes member by member (`process`,
  // `performance`) reads as one object that answers each member by this
  // file's rule.
  if (nodeGlobalObjectMembers(name) !== undefined) {
    // The receiver of a member access is not a read of the object: the
    // member's own lowering answers it (a lowering that probes its receiver
    // first takes the refusal as "no value" and goes on), and a member none
    // answers is refused by name. Building the object here would leave it,
    // and the object model it needs, in every program that writes
    // `process.exitCode = 1`.
    const member = receiverOfMember(node);
    if (member !== null) lowerer.nodeValueFence(`${name}.${member}`, node.parent ?? node);
    // A read whose value only feeds a truthiness test (`if (process)`,
    // `process && process.env`) needs no object either: Node's is truthy.
    if (truthinessOnly(lowerer, node)) return boolLit(true, loc);
    return nodeObjectValue(lowerer, name, node, loc);
  }
  lowerer.nodeValueFence(name, node);
}

/** The Node global classes whose value native code constructs the same
 * object the direct `new` builds. A read answers the interned constructor
 * the checked-dynamic construction dispatches by name, so a value stored,
 * compared or passed on is that constructor and `new` through it builds a
 * real instance. Each implementing unit (the abort, event-target and error
 * units) links through the runtime-feature scan of this value
 * (runtime-features.ts); MessageChannel's worker unit has no libCall of its
 * own there, so the frontend requests it here. */
const CONSTRUCTIBLE_GLOBAL_CLASSES: ReadonlySet<string> = new Set([
  "MessageChannel",
  "AbortController",
  "Event",
  "CustomEvent",
  "EventTarget",
  "DOMException",
]);

/** Whether `name` is a global class whose value constructs (lower-classes.ts
 * reads this to let a JavaScript `new` reach that value). */
export function isConstructibleGlobalClass(name: string): boolean {
  return CONSTRUCTIBLE_GLOBAL_CLASSES.has(name);
}

/** The constructible value of the global class `name`, or null. The wasi
 * target has no worker threads, so there the value keeps the direct
 * construction's refusal (the SC2020 the read's refusing value throws). */
function constructibleGlobalValue(lowerer: Lowerer, name: string, loc: SrcLoc): IrExpr | null {
  if (!CONSTRUCTIBLE_GLOBAL_CLASSES.has(name) || lowerer.targetPlatform === "wasi") return null;
  if (name === "MessageChannel") lowerer.usesWorkers = true;
  return {
    kind: "libCall",
    fn: "dyn.globalConstructor",
    args: [strLit(name, loc)],
    type: DYN,
    loc,
  };
}

/** The member `node` is the receiver of (`node.member`, `node["member"]`,
 * through parentheses), "[…]" for a computed key, or null when `node` is
 * not the receiver of a member access. */
function receiverOfMember(node: ts.Node): string | null {
  let read: ts.Node = node;
  while (read.parent !== undefined && ts.isParenthesizedExpression(read.parent)) read = read.parent;
  const parent = read.parent;
  if (parent === undefined) return null;
  if (ts.isPropertyAccessExpression(parent) && parent.expression === read) return parent.name.text;
  if (ts.isElementAccessExpression(parent) && parent.expression === read) {
    const key = parent.argumentExpression;
    return ts.isStringLiteralLike(key) ? key.text : "[…]";
  }
  return null;
}

/** The value the program's global lookup (global-values.ts) holds for the
 * global `name` when no lowering has one: what the bare spelling reads,
 * without a refusal of its own. Null for a value whose read is refused,
 * which the runtime refuses when the name is asked for. `readStored` says
 * the program reads the name off a stored global object (`root.process`):
 * that read is a read of the object, wherever its value goes. */
export function storedGlobalValue(
  lowerer: Lowerer,
  name: string,
  node: ts.Node,
  loc: SrcLoc,
  readStored = false,
): IrExpr | null {
  const kind = nodeGlobalKind(name);
  if (kind === null) return null;
  if (kind.kind === "function")
    return (
      constructibleGlobalValue(lowerer, name, loc) ?? globalFunctionFenceValue(lowerer, name, loc)
    );
  // The object of `process` or `performance` is held only by a program that
  // reads it as a value somewhere: its bare spelling then answers the same
  // object, and identity across the spellings is what the stored read is
  // for. A program that never reads it keeps the refusal, and does not
  // carry the object.
  return nodeGlobalObjectMembers(name) !== undefined &&
    (readStored || programReadsGlobalValue(lowerer, name))
    ? nodeObjectValue(lowerer, name, node, loc, readStored)
    : null;
}

/** Whether `node` is an expression whose value only feeds a truthiness test. */
function truthinessOnly(lowerer: Lowerer, node: ts.Node): boolean {
  return (
    (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) &&
    isTruthinessOnlyRead(lowerer, node)
  );
}

/** Whether a JavaScript source of the program spells the global `name` as a
 * value: the bare name or `globalThis.name`, in a position that reads the
 * object. Decided from the syntax tree and the symbols, once per name
 * (program-facts.ts, "reads-node-object-value"). */
function programReadsGlobalValue(lowerer: Lowerer, name: string): boolean {
  const cached = lowerer.nodeObjectValueReads.get(name);
  if (cached !== undefined) return cached;
  const modules = lowerer.moduleOrder.length > 0 ? lowerer.moduleOrder : [lowerer.entry];
  let found = false;
  for (const sf of modules) {
    if (found) break;
    if (!isJsSourceFile(sf)) continue;
    ts.walkPreorder(sf, (node) => {
      if (!ts.isIdentifier(node) || node.text !== name) return undefined;
      const parent = node.parent;
      // `globalThis.name`: the access is the read.
      const read: ts.Expression =
        parent !== undefined && ts.isPropertyAccessExpression(parent) && parent.name === node
          ? parent
          : node;
      // Neither the receiver of a member access, nor a `typeof` operand, nor
      // a truthiness test reads the object (unloweredGlobalValue).
      if (receiverOfMember(read) !== null || truthinessOnly(lowerer, read)) return undefined;
      let outer: ts.Node | undefined = read.parent;
      while (outer !== undefined && ts.isParenthesizedExpression(outer)) outer = outer.parent;
      if (outer !== undefined && ts.isTypeOfExpression(outer)) return undefined;
      if (stdlibGlobalNameOf(lowerer, read) !== name) return undefined;
      found = true;
      return "stop";
    });
  }
  lowerer.nodeObjectValueReads.set(name, found);
  return found;
}

/** Whether the program indexes a value that holds the Node global object
 * `name`, by a key that can name the builtin loader, or lets such a value
 * escape to code the compiler does not follow.
 *
 * A `const` the compiler follows keeps the object as a table and nothing
 * more, which is what a module that reads `globalThis.process` and some of
 * its members by name needs (issue #5649). A read by a key the compiler
 * cannot resolve (`held[key]`), by the loader's own name
 * (`held.getBuiltinModule`, `held["getBuiltinModule"]`), and a value that
 * leaves through an argument, a return, a mutable binding or a container can
 * hand the loader a module id no one resolved, so the loader's module table
 * keeps every unhostable member's build-time diagnostic
 * (lower-builtin-values.ts's settleLoaderSpeculation). A literal member that
 * is not the loader (`held.cwd`, `typeof held.platform`) answers nothing the
 * target cannot host and does not count. */
function programIndexesNodeObject(lowerer: Lowerer, name: string): boolean {
  const cached = lowerer.nodeObjectIndexes.get(name);
  if (cached !== undefined) return cached;
  // The walk below reads bindings the sources declare; an answer computed
  // from the same sources cannot depend on it, so a false entry also stops a
  // re-entry from looping.
  lowerer.nodeObjectIndexes.set(name, false);
  const modules = lowerer.moduleOrder.length > 0 ? lowerer.moduleOrder : [lowerer.entry];
  let found = false;
  for (const sf of modules) {
    if (found) break;
    if (!isJsSourceFile(sf)) continue;
    const aliases = nodeObjectAliases(lowerer, sf, name);
    if (aliases.size === 0) continue;
    ts.walkPreorder(sf, (node) => {
      if (!ts.isIdentifier(node) || !readsAlias(lowerer, aliases, node)) return undefined;
      if (isBindingName(node)) return undefined;
      if (!holdsLoaderOrEscapes(node)) return undefined;
      found = true;
      return "stop";
    });
  }
  lowerer.nodeObjectIndexes.set(name, found);
  return found;
}

/** The bindings of one JavaScript source that hold the Node global object
 * `name`, by the name each is spelled with: a `const`, `let` or `var`
 * initialized with the global object or with one of these bindings (`const
 * root = globalThis; const process = root.process` resolves the second step
 * through stdlibGlobalNameOf). The answer grows to a fixpoint, so an alias
 * of an alias counts.
 *
 * Each entry holds the binding's symbol, not just its name: a property name
 * (`{ process: 1 }`) or a binding that shadows the alias in another scope is
 * a different symbol, and reading it neither holds the object nor samples
 * the loader. */
function nodeObjectAliases(
  lowerer: Lowerer,
  sf: ts.SourceFile,
  name: string,
): Map<string, ReadonlySet<ts.Symbol>> {
  const aliases = new Map<string, Set<ts.Symbol>>();
  for (;;) {
    let grew = false;
    ts.walkPreorder(sf, (node) => {
      if (!ts.isVariableDeclaration(node) || !ts.isIdentifier(node.name)) return undefined;
      const initializer = node.initializer;
      if (initializer === undefined) return undefined;
      const symbol = lowerer.checker.getSymbolAtLocation(node.name);
      if (symbol === undefined || aliases.get(node.name.text)?.has(symbol) === true)
        return undefined;
      let read: ts.Expression = initializer;
      while (ts.isParenthesizedExpression(read)) read = read.expression;
      const holds =
        stdlibGlobalNameOf(lowerer, read) === name ||
        (ts.isIdentifier(read) && readsAlias(lowerer, aliases, read));
      if (!holds) return undefined;
      const bound = aliases.get(node.name.text) ?? new Set<ts.Symbol>();
      bound.add(symbol);
      aliases.set(node.name.text, bound);
      grew = true;
      return undefined;
    });
    if (!grew) return aliases;
  }
}

/** Whether the identifier `read` reads a binding the aliases hold: the
 * symbol it resolves to is one the same name's declarations bound. */
function readsAlias(
  lowerer: Lowerer,
  aliases: ReadonlyMap<string, ReadonlySet<ts.Symbol>>,
  read: ts.Identifier,
): boolean {
  const bound = aliases.get(read.text);
  if (bound === undefined) return false;
  const symbol = identifierReadSymbol(lowerer, read);
  return symbol !== undefined && bound.has(symbol);
}

/** Whether the identifier is a name a declaration binds, not a read of it. */
function isBindingName(node: ts.Node): boolean {
  const parent = node.parent;
  if (parent === undefined) return false;
  if (ts.isVariableDeclaration(parent) || ts.isParameter(parent)) return parent.name === node;
  if (ts.isBindingElement(parent)) return parent.name === node;
  return (
    (ts.isFunctionDeclaration(parent) || ts.isClassDeclaration(parent)) && parent.name === node
  );
}

/** Whether a read of a value holding a Node global object names the loader
 * or leaves the compiler's sight: an element read by a key it cannot
 * resolve, the loader's own name under a literal key, or a value that goes
 * on to an argument, a return, a mutable binding or a container. */
function holdsLoaderOrEscapes(reference: ts.Identifier): boolean {
  const member = receiverOfMember(reference);
  if (member !== null) return member === "[…]" || member === "getBuiltinModule";
  return storedAt(reference);
}

/** The value of a Node global object native code has no object for
 * (`process`, `performance`): one object per program, built on first read,
 * that has every member Node's object has. A function member is its real
 * function value where the spelled member has one and the refusing function
 * value otherwise, the same function either way; a data member the runtime
 * answers exactly is a getter over the same read the spelled member
 * performs, so it is as live as that read; every other member is a getter
 * that throws the refusal naming it, including one whose value in a fresh
 * Node process is undefined (`exitCode`): the program can assign it, and a
 * value fixed when the object was built would go stale. A write to a data
 * member through the object is refused by name too: the state is the
 * runtime's, written where the member is spelled. The object is frozen:
 * redefining a member, replacing a function member or adding a key throws
 * a TypeError, because the spelled members never read this object and
 * could not follow the change. So `typeof`, identity
 * (`perf === performance`, membership in the harness's known-globals Set),
 * `in` and the `typeof` of each function member are Node's, a name Node's
 * object does not have reads undefined, and nothing the object cannot
 * answer is answered wrongly. The spelled members (`process.argv`, `performance.now()`)
 * never come here: they are lowered where they are written. */
function nodeObjectValue(
  lowerer: Lowerer,
  name: string,
  node: ts.Node,
  loc: SrcLoc,
  stored = false,
): IrExpr {
  // An object the program stores leaves the compiler's sight (an argument, a
  // return, a mutable binding, a container, a read off a value that can be
  // the global object): whatever it does with it next can name a member by a
  // key only the run time knows, so the loader its census keeps must keep its
  // build-time diagnostics (lower-builtin-values.ts's settleLoaderSpeculation).
  // The same holds for a program that indexes a value holding the object by a
  // key that can name the loader, and for one that lets such a value escape
  // (programIndexesNodeObject). A table entry of the global lookup, whose node
  // is the module, and a const the compiler follows reach the loader only
  // where the source spells it or indexes it.
  if (
    stored ||
    (!ts.isSourceFile(node) && storedAt(node)) ||
    programIndexesNodeObject(lowerer, name)
  )
    lowerer.nodeObjectsStored.add(name);
  const helper = `%builtin.object.${name}`;
  if (lowerer.liftedFnNamed(helper) === undefined) defineNodeObject(lowerer, name, helper, node);
  lowerer.nodeObjectTables.add(helper);
  lowerer.noteEdge(helper);
  return { kind: "call", callee: helper, args: [], type: DYN, loc };
}

function defineNodeObject(lowerer: Lowerer, name: string, helper: string, node: ts.Node): void {
  const loc = locOf(node);
  const storage = `%g.${helper}`;
  const ready = `${storage}%ready`;
  lowerer.globalsList.push(
    { id: storage, name: `${name} object value`, type: DYN, mutable: true },
    { id: ready, name: "%ready", type: BOOL, mutable: true },
  );
  const dyn = (value: IrExpr): IrExpr => lowerer.coerceToExpected(value, DYN);
  const field = (key: string, value: IrExpr): { key: IrExpr; value: IrExpr } => ({
    key: strLit(key, loc),
    value,
  });
  // Node's own enumerable properties are the module census's keys (the
  // process module's exports object is the process object); an object the
  // module census does not describe has its members on its prototype, so
  // none is enumerable here.
  const module = builtinModuleMemberCensus(name);
  const order = new Map((module?.ownNames ?? []).map((member, index) => [member, index]));
  const members = [...(nodeGlobalObjectMembers(name) ?? [])].sort(
    ([a], [b]) => (order.get(a) ?? order.size) - (order.get(b) ?? order.size),
  );
  const body: IrStmt[] = [
    {
      kind: "if",
      cond: varRef(ready, BOOL, loc),
      then: [{ kind: "return", value: varRef(storage, DYN, loc), loc }],
      else_: null,
      loc,
    },
    {
      kind: "assign",
      localId: storage,
      value: { kind: "dynObjLit", fields: [], type: DYN, loc },
      loc,
    },
  ];
  // One setter for every accessor member: a write through the held object
  // is refused by name. Without it the write would be dropped in a sloppy
  // source and `process.exitCode` would keep its value, silently.
  const assign = `%builtin.assign.${name}`;
  const assignDiag = nodeObjectMemberWriteDiag(name, loc);
  defineRefusingFunction(lowerer, assign, assignDiag, locatedFenceMessage(assignDiag, node), loc);
  const setter = field("set", refusingFunctionRef(assign, "set", 1, loc));
  for (const [member, kind] of members) {
    const display = `${name}.${member}`;
    const enumerable = field(
      "enumerable",
      dyn(boolLit(module?.keys.includes(member) === true, loc)),
    );
    const configurable = field("configurable", dyn(boolLit(true, loc)));
    let descriptor: { key: IrExpr; value: IrExpr }[];
    const exact =
      kind.kind === "value" ? exactObjectMember(lowerer, name, member, node, loc) : null;
    if (kind.kind === "function") {
      // The function the spelled member reads (`held.nextTick ===
      // process.nextTick`, and a call through the stored object runs it);
      // `performance.now` answers the program's one unbound method, the same
      // function a `performance.now` value read answers, so a chosen clock
      // (`cond ? performance : Date`) keeps `clock.now()` working and the
      // two spellings are identical; the refusing function the spelled read
      // answers otherwise.
      const real =
        name === "process"
          ? processFunctionMemberValue(lowerer, member, loc, true)
          : name === "performance"
            ? performanceFunctionMemberValue(lowerer, member, loc, () => ({
                kind: "call",
                callee: helper,
                args: [],
                type: DYN,
                loc,
              }))
            : null;
      descriptor = [
        field("value", dyn(real ?? memberFunctionFence(lowerer, display, member, kind, node, loc))),
        field("writable", dyn(boolLit(true, loc))),
        enumerable,
        configurable,
      ];
    } else if (exact !== null) {
      const getter = `%builtin.get.${display}`;
      lowerer.liftedFns.push({
        name: getter,
        params: [],
        locals: [],
        returnType: DYN,
        body: [{ kind: "return", value: dyn(exact), loc }],
        loc,
      });
      descriptor = [
        field("get", refusingFunctionRef(getter, member, 0, loc)),
        setter,
        enumerable,
        configurable,
      ];
    } else {
      const lifted = `%builtin.fence.${display}`;
      const diag = nodeValueDiag(display, loc);
      defineRefusingFunction(lowerer, lifted, diag, locatedFenceMessage(diag, node), loc);
      descriptor = [
        field("get", refusingFunctionRef(lifted, member, 0, loc)),
        setter,
        enumerable,
        configurable,
      ];
    }
    body.push({
      kind: "exprStmt",
      expr: {
        kind: "libCall",
        fn: "dyn.defineProperty",
        args: [
          varRef(storage, DYN, loc),
          dyn(strLit(member, loc)),
          { kind: "dynObjLit", fields: descriptor, type: DYN, loc },
        ],
        type: DYN,
        loc,
      },
      loc,
    });
  }
  // The object is frozen once it is built. The spelled members
  // (`process.pid`, `process.nextTick(f)`) are lowered where they are
  // written and never consult this object, so a member the program could
  // redefine or replace through a held reference would make the object and
  // the spelled read disagree, silently. Frozen, a redefinition, a
  // replaced function member and a new key each throw a TypeError where
  // they are made; a write to a data member is still refused by name by
  // the setter above.
  body.push(
    {
      kind: "exprStmt",
      expr: {
        kind: "libCall",
        fn: "dyn.freeze",
        args: [varRef(storage, DYN, loc)],
        type: DYN,
        loc,
      },
      loc,
    },
    { kind: "assign", localId: ready, value: boolLit(true, loc), loc },
    { kind: "return", value: varRef(storage, DYN, loc), loc },
  );
  lowerer.liftedFns.push({ name: helper, params: [], locals: [], returnType: DYN, body, loc });
  lowerer.shareHelper(helper);
}

/** A data member of a Node global object whose value the runtime answers
 * exactly, as an expression that needs no local of its own (it becomes the
 * body of a getter): the process members a destructuring reads
 * (processDataMemberValue), the two process constants, and
 * `performance.timeOrigin` and `performance.nodeTiming`. Null for the
 * others. */
function exactObjectMember(
  lowerer: Lowerer,
  object: string,
  member: string,
  node: ts.Node,
  loc: SrcLoc,
): IrExpr | null {
  if (object === "performance") {
    if (member === "timeOrigin") return performanceTimeOrigin(lowerer, loc);
    // performance.nodeTiming: the milestone record, as a checked-dynamic
    // object (its class carries the prototype's toJSON and inspect).
    if (member === "nodeTiming")
      return { kind: "dynFrom", value: perfNodeTimingValue(lowerer, loc), type: DYN, loc };
    return null;
  }
  if (object !== "process") return null;
  if (member === "debugPort") return numLit(9229, loc);
  if (member === "sourceMapsEnabled") return boolLit(false, loc);
  // `env` is a snapshot typed by its binding and has none here.
  return member === "env" ? null : processDataMemberValue(lowerer, member, node, loc);
}

/** The value of the member `bi` of a builtin module. `esmNamed` is a named
 * ES import binding, which Node refuses to link for a name the module does
 * not export; the other spellings (a member of the exports object, a
 * destructured require) read undefined for such a name. */
export function unloweredModuleMemberValue(
  lowerer: Lowerer,
  bi: { module: string; member: string },
  node: ts.Expression,
  loc: SrcLoc,
  esmNamed: boolean,
): IrExpr {
  // node:crypto's subtle export: the Crypto object's own SubtleCrypto,
  // read through the same object the direct path initializes. A direct
  // property read evaluates its receiver exactly once, as Node does: a
  // factory call typed as the module must run, and may throw.
  if (bi.module === "crypto" && bi.member === "subtle") {
    const value = lowerer.webcryptoSubtleValue(loc);
    if (ts.isPropertyAccessExpression(node) && !node.questionDotToken) {
      const receiver = lowerer.lowerExpr(node.expression);
      return {
        kind: "seqExpr",
        stmts: [{ kind: "exprStmt", expr: receiver, loc }],
        result: value,
        type: DYN,
        loc,
      };
    }
    return value;
  }
  // async_hooks.asyncWrapProviders: Node's published provider table, which
  // the runtime builds exactly (scr_ah_providers).
  if (bi.module === "async_hooks" && bi.member === "asyncWrapProviders")
    return { kind: "libCall", fn: "ah.providers", args: [], type: DYN, loc };
  const display = `${bi.module}.${bi.member}`;
  const hint = builtinFenceHintOf(bi.module, bi.member);
  const kind = nodeModuleMemberKind(bi.module, bi.member);
  // A module the census does not describe keeps the refusal that names the
  // member.
  if (kind === undefined) {
    const symbol = ts.isIdentifier(node) ? lowerer.resolveValueSymbol(node) : undefined;
    lowerer.noLowering(display, node, hint, symbol);
  }
  if (kind === null) {
    // Not an own property of the exports object: a name it inherits
    // (`fs.hasOwnProperty`) is Node's and stays refused; any other name
    // reads undefined, except through a named import.
    const inherited = builtinModuleMemberCensus(bi.module)?.inherited.includes(bi.member) === true;
    if (inherited || esmNamed) lowerer.nodeValueFence(display, node, hint);
    return dynUndefinedExpr(loc);
  }
  if (kind.kind === "function") {
    refuseUnmodeledMember(lowerer, display, node);
    return builtinFunctionFenceValue(lowerer, bi, node, loc);
  }
  lowerer.nodeValueFence(display, node, hint);
}

/** The members a refusing function value answers as Node does. */
const FUNCTION_VALUE_MEMBERS: ReadonlySet<string> = new Set(["name", "length"]);

/** Refuses, by name, a member read spelled on a function native code has no
 * value for (`fs.realpath.native`, `process.memoryUsage.rss`, `URL.prototype`
 * where nothing lowers it): the refusing function value models `name` and
 * `length` only, so any other member read off it would answer undefined
 * where Node has the function's own property. A read that is not the
 * receiver of such an access returns. */
function refuseUnmodeledMember(lowerer: Lowerer, display: string, node: ts.Node): void {
  const member = receiverOfMember(node);
  if (member === null || FUNCTION_VALUE_MEMBERS.has(member)) return;
  lowerer.nodeValueFence(
    member === "[…]" ? `${display}[…]` : `${display}.${member}`,
    node.parent ?? node,
  );
}

/** A member read whose Node answer the member's declared type does not
 * describe, in a JavaScript source. The caller answers these before the
 * typed lowerings and does not narrow the result to the declared type:
 *
 *   - An ES module namespace object has exactly the module's exports. A
 *     name the exports object owns but does not enumerate is not one of
 *     them (`import * as zlib` has no `Z_NO_FLUSH`; the default import and
 *     require() have it), and Node reads undefined. The declaration
 *     describes the exports object.
 *   - `process.connected` is declared boolean and is undefined in a process
 *     that was not started with an IPC channel.
 *
 * TypeScript sources keep the typed read: a value of undefined would
 * contradict the declaration the program was checked against. */
export function untypedNodeMemberRead(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
  loc: SrcLoc,
): IrExpr | null {
  const shape = lowerer.builtinNamespaceShapeOf(expr.expression);
  if (
    shape?.flavor === "esm" &&
    builtinModuleHasMember(shape.module, "esm", expr.name.text) === false
  )
    return dynUndefinedExpr(loc);
  if (expr.name.text === "connected" && nodeGlobalObjectOf(lowerer, expr.expression) === "process")
    return exactProcessMember(lowerer, "connected", expr, loc);
  return null;
}

/** The Node global object `expr` names, as the census names it: "process",
 * "performance", "console", "crypto", "navigator" through any spelling of
 * the global (the bare name, `globalThis.name`, an alias, the builtin module
 * member that is the same object), a global function or class that has
 * statics ("URL", "AbortSignal"), and "crypto.subtle" for the `subtle`
 * member of the WebCrypto object. Null for anything else. */
export function nodeGlobalObjectOf(lowerer: Lowerer, expr: ts.Expression): string | null {
  let inner = expr;
  while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
  const name = stdlibGlobalNameOf(lowerer, inner);
  if (name !== null)
    return nodeGlobalObjectMemberKind(name, "constructor") === undefined ? null : name;
  // `import { performance } from "node:perf_hooks"`, `perf_hooks.performance`,
  // `crypto.webcrypto`: the module member that is the global object.
  const bi = ts.isIdentifier(inner)
    ? lowerer.builtinImportOf(inner)
    : ts.isPropertyAccessExpression(inner) && !inner.questionDotToken
      ? lowerer.builtinMemberOf(inner)
      : null;
  if (bi !== null) {
    if (bi.module === "crypto" && bi.member === "webcrypto") return "crypto";
    if (isGlobalMember(bi) && nodeGlobalObjectMemberKind(bi.member, "constructor") !== undefined)
      return bi.member;
    return null;
  }
  if (
    ts.isPropertyAccessExpression(inner) &&
    !inner.questionDotToken &&
    inner.name.text === "subtle" &&
    nodeGlobalObjectOf(lowerer, inner.expression) === "crypto"
  )
    return "crypto.subtle";
  return null;
}

/** The value the exact Node global-member table answers for `object.member`
 * without a refusal: a name the object does not have (undefined) and the
 * cheap exact data members. Null for everything else — a function member,
 * a value the table only refuses by name, a member whose declaration
 * describes a value the object itself carries, and a name the census does
 * not list on an object whose compiled read consults the runtime object
 * (node-values.ts). Callers that must fall through to the ordinary member
 * read use this; the property path keeps unloweredGlobalObjectMember, whose
 * refusing function value still models `typeof` and identity for a member
 * without a value lowering. */
export function exactGlobalObjectMember(
  lowerer: Lowerer,
  object: string,
  member: string,
  node: ts.Node,
  loc: SrcLoc,
): IrExpr | null {
  if (object === "process") {
    // `mainModule` is the entry module in a CommonJS program, a value
    // native code has no object for: the ordinary read keeps its refusal.
    if (processMemberNeedsCommonJsMain(member) && !isNodeEsmFile(lowerer.entry, lowerer.program))
      return null;
    const exact = exactProcessMember(lowerer, member, node, loc);
    if (exact !== null) return exact;
  }
  if (object === "performance" && member === "timeOrigin")
    return performanceTimeOrigin(lowerer, loc);
  const kind = nodeGlobalObjectMemberKind(object, member);
  if (kind !== null) return null;
  // A member the census does not list is absent at run time only for an
  // object whose compiled read answers from the census. `crypto`,
  // `crypto.subtle` and `Array` keep the ordinary runtime property lookup
  // (node-values.ts), so a constant-key read answers the value the program
  // installed, a getter's result, or undefined, as Node does.
  if (nodeGlobalObjectReadsRuntimeMembers(object)) return null;
  // A name the global function's census does not list is not absent: the
  // function inherits Function.prototype's members.
  if (nodeGlobalKind(object)?.kind === "function") return null;
  return dynUndefinedExpr(loc);
}

/** The value of the member `member` of the Node global object `object`
 * ("process", "performance", "console", "crypto", "navigator",
 * "crypto.subtle"), or null when the census does not describe `object`. */
export function unloweredGlobalObjectMember(
  lowerer: Lowerer,
  object: string,
  member: string,
  node: ts.Node,
  loc: SrcLoc,
  declared = false,
): IrExpr | null {
  const kind = nodeGlobalObjectMemberKind(object, member);
  if (kind === undefined) return null;
  const staticOf = nodeGlobalKind(object)?.kind === "function";
  // A global function's census lists its own statics. A name it does not
  // list is not thereby absent: every function has `name` and `length` and
  // inherits Function.prototype's members, which the function value answers.
  if (kind === null && staticOf) return null;
  // A member the declarations name (`declared`) may have a lowering after
  // this rule, or a run-time object that answers it: `crypto.subtle` is a
  // member of the WebCrypto object, `Float32Array.BYTES_PER_ELEMENT` a
  // constant. It is answered here only where native code is known to answer
  // members at their spelling alone: on an object it has no run-time object
  // for (`process`, `performance`, and a nested object such as
  // `crypto.subtle`), and for a static function, whose value nothing else
  // provides.
  if (declared) {
    const spelledOnly = staticOf
      ? kind?.kind === "function"
      : object.includes(".") || jsGlobalValueByName(lowerer, object, loc, false) === null;
    if (!spelledOnly) return null;
  }
  // The member is itself read for a member the function value would not
  // model (`process.memoryUsage.rss`): leave it to the lowering or the
  // fence that names it.
  if (kind?.kind === "function" && declared && readsMemberOf(node)) return null;
  const display = `${object}.${member}`;
  if (object === "process") {
    const exact = exactProcessMember(lowerer, member, node, loc);
    if (exact !== null) return exact;
  }
  if (object === "performance" && member === "timeOrigin")
    return performanceTimeOrigin(lowerer, loc);
  // `performance.now` read as a value is the program's one unbound method:
  // the same function the held performance object's member holds, so
  // identity holds across the two spellings. Node's method checks its
  // receiver, which the method itself does.
  if (object === "performance" && member === "now")
    return performanceNowMethodValue(lowerer, loc, () =>
      nodeObjectValue(lowerer, "performance", node, loc),
    );
  if (kind === null) {
    // A member the census does not list is absent at run time only for an
    // object whose compiled read answers from the census. `crypto`,
    // `crypto.subtle` and `Array` keep the ordinary runtime property
    // lookup: null leaves it to the caller's dynamic read, which answers
    // the value the program installed, a getter's result, or undefined, as
    // Node does. Every other object answers from the census
    // (node-values.ts), which is a statement about the read, not about
    // Node's object.
    return nodeGlobalObjectReadsRuntimeMembers(object) ? null : dynUndefinedExpr(loc);
  }
  if (kind.kind === "function") {
    refuseUnmodeledMember(lowerer, display, node);
    return memberFunctionFence(lowerer, display, member, kind, node, loc);
  }
  lowerer.nodeValueFence(display, node);
}

/** Whether `node` is the receiver of a member access other than `name` and
 * `length`. */
function readsMemberOf(node: ts.Node): boolean {
  const member = receiverOfMember(node);
  return member !== null && !FUNCTION_VALUE_MEMBERS.has(member);
}

/** A refusing function value for the member function `display`. */
function memberFunctionFence(
  lowerer: Lowerer,
  display: string,
  name: string,
  kind: NodeValueKind & { kind: "function" },
  node: ts.Node,
  loc: SrcLoc,
): IrExpr {
  const lifted = `%builtin.fence.${display}`;
  const diag = nodeValueDiag(display, loc);
  defineRefusingFunction(lowerer, lifted, diag, locatedFenceMessage(diag, node), loc);
  return refusingFunctionRef(lifted, name, kind.length, loc);
}

/** The process members whose Node value is cheap and exact, and the ones
 * the process object has only in some processes. Null for the others.
 *
 *   - `debugPort` is 9229 unless a flag moves it, and no flag reaches a
 *     compiled program.
 *   - `sourceMapsEnabled` is false without `--enable-source-maps`;
 *     `process.setSourceMapsEnabled` is refused, so it stays false.
 *   - `connected` is the channel's state in a process started with an IPC
 *     channel and undefined in any other.
 *   - The other IPC members (`channel`) are undefined without a channel and
 *     refused by name with one.
 *   - `mainModule` is the entry module when the entry is CommonJS (refused:
 *     native code has no module object) and undefined when it is an ES
 *     module. */
function exactProcessMember(
  lowerer: Lowerer,
  member: string,
  node: ts.Node,
  loc: SrcLoc,
): IrExpr | null {
  if (member === "debugPort") return numLit(9229, loc);
  if (member === "sourceMapsEnabled") return boolLit(false, loc);
  if (processMemberNeedsIpc(member)) {
    const display = `process.${member}`;
    const withChannel: IrExpr =
      member === "connected"
        ? lowerer.coerceToExpected(
            { kind: "libCall", fn: "process.connected", args: [], type: BOOL, loc },
            DYN,
          )
        : refusalCall(lowerer, display, node, loc);
    return {
      kind: "ternary",
      cond: processHasIpc(lowerer, loc),
      then: withChannel,
      else_: dynUndefinedExpr(loc),
      type: DYN,
      loc,
    };
  }
  if (processMemberNeedsCommonJsMain(member)) {
    if (isNodeEsmFile(lowerer.entry, lowerer.program)) return dynUndefinedExpr(loc);
    lowerer.nodeValueFence(`process.${member}`, node);
  }
  return null;
}

/** An expression that throws the named refusal of `display` when it is
 * evaluated: the call of its refusing function. Used where only one arm of
 * a run-time condition refuses. */
function refusalCall(lowerer: Lowerer, display: string, node: ts.Node, loc: SrcLoc): IrExpr {
  const lifted = `%builtin.fence.${display}`;
  const diag = nodeValueDiag(display, loc);
  defineRefusingFunction(lowerer, lifted, diag, locatedFenceMessage(diag, node), loc);
  lowerer.noteEdge(lifted);
  return { kind: "call", callee: lifted, args: [], type: DYN, loc };
}

/** Node's `typeof` for the Node value `expr` names (a builtin import
 * binding, a member of a builtin module, a global, a member of a Node
 * global object), from the census; null when `expr` names none, or when
 * Node's answer depends on the platform or the read throws. typeof.ts asks
 * only after the operand's own lowering refused: `typeof` needs no value, so
 * a value native code does not have still answers Node's type
 * (`typeof SHARE_ENV` is "symbol"). */
export function nodeValueTypeof(lowerer: Lowerer, expr: ts.Expression): string | null {
  let inner = expr;
  while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
  let kind: NodeValueKind | null | undefined;
  if (ts.isIdentifier(inner)) {
    const bi = lowerer.builtinImportOf(inner);
    if (bi !== null) kind = nodeModuleMemberKind(bi.module, bi.member);
    else {
      const name = stdlibGlobalNameOf(lowerer, inner);
      kind = name === null ? null : nodeGlobalKind(name);
    }
  } else if (ts.isPropertyAccessExpression(inner) && !inner.questionDotToken) {
    const object = nodeGlobalObjectOf(lowerer, inner.expression);
    if (object !== null) kind = nodeGlobalObjectMemberKind(object, inner.name.text);
    else if (stdlibGlobalNameOf(lowerer, inner.expression) === "globalThis") {
      const name = stdlibGlobalNameOf(lowerer, inner);
      kind = name === null ? null : nodeGlobalKind(name);
    } else {
      const bi = lowerer.builtinMemberOf(inner);
      kind = bi === null ? null : nodeModuleMemberKind(bi.module, bi.member);
    }
  }
  if (kind === null || kind === undefined) return null;
  if (kind.kind === "function") return "function";
  return TYPEOF_ANSWERS.has(kind.type) ? kind.type : null;
}

/** The `typeof` answers a census value can have. "throws" marks a getter
 * that throws and "platform" a value that depends on the operating system,
 * neither of which is an answer; a member that is undefined in a fresh
 * Node process (`process.exitCode`, an emitter's `_maxListeners`) is state
 * the program can set, so its type is not a fact about the name either. */
const TYPEOF_ANSWERS: ReadonlySet<string> = new Set([
  "object",
  "number",
  "string",
  "boolean",
  "symbol",
  "bigint",
]);
