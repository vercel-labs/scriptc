import * as ts from "../../ts7/adapter.js";
import { locOf } from "../../program.js";
import { resolve } from "node:path";
import {
  isWorkerConstructor,
  workerEntryValuePath,
  workerModulePath,
  workerSourcePath,
} from "../../worker-target.js";
import { boundLoadValues } from "../../specifier-bounds.js";
import { isFallbackDtsPath, tsgoPath } from "../../dts-paths.js";
import { isIslandProgramModule } from "../../../node-islands/boundary.js";
import { varRef } from "../../../ir/build.js";
import {
  BOOL,
  DYN,
  F64,
  STRING,
  SYMBOL_T,
  UNDEFINED_T,
  VOID,
  isFfiCallbackParam,
  type IrExpr,
  type IrStmt,
  type SrcLoc,
} from "../../../ir/ir.js";
import { transferArgMayCarryBuffer } from "../buffers.js";
import type { Lowerer } from "../lowerer.js";

export function lowerWorkerMetadata(
  lowerer: Lowerer,
  member: string,
  loc: SrcLoc,
  synthetic = false,
): IrExpr | null {
  const value = lowerWorkerMetadataValue(lowerer, member, loc);
  // A worker_threads member value means the program runs or reads worker
  // state: prepared to run on a worker thread, it keeps its generated storage
  // thread-local (ir.ts workerThreads). Port-only shapes below do not.
  //
  // `synthetic` marks a call that builds a module object's member table
  // (the process object's builtin loader lists worker_threads members, and a
  // namespace value lists them for its getter): listing a member is not the
  // program reading it, so it does not decide the fact.
  if (value !== null && !synthetic) lowerer.workerThreads = true;
  return value;
}

function lowerWorkerMetadataValue(lowerer: Lowerer, member: string, loc: SrcLoc): IrExpr | null {
  switch (member) {
    case "SHARE_ENV":
      // The env option's "share the parent's environment" marker. The worker
      // unit owns its identity (scr_worker_share_env), so reading it links
      // that unit like any other worker API.
      lowerer.usesWorkers = true;
      return { kind: "libCall", fn: "worker.shareEnv", args: [], type: SYMBOL_T, loc };
    case "isMainThread":
      return { kind: "libCall", fn: "worker.isMainThread", args: [], type: BOOL, loc };
    case "threadId":
      return { kind: "libCall", fn: "worker.threadId", args: [], type: F64, loc };
    case "workerData":
      return { kind: "libCall", fn: "worker.data", args: [], type: DYN, loc };
    case "parentPort":
      /* The port's EventTarget surface (onmessage, addEventListener)
       * dispatches through the event target unit's table, so reading the
       * port installs it before the program can register a listener. */
      return {
        kind: "seqExpr",
        stmts: [
          {
            kind: "exprStmt",
            expr: { kind: "libCall", fn: "event.broadcastInstall", args: [], type: VOID, loc },
            loc,
          },
        ],
        result: { kind: "libCall", fn: "worker.parentPort", args: [], type: DYN, loc },
        type: DYN,
        loc,
      };
    case "isInternalThread":
      return { kind: "boolLit", value: false, type: BOOL, loc };
    case "resourceLimits":
      return { kind: "libCall", fn: "worker.resourceLimits", args: [], type: DYN, loc };
    case "threadName":
      return { kind: "libCall", fn: "worker.threadName", args: [], type: DYN, loc };
    default:
      return null;
  }
}

export function lowerWorkerNew(lowerer: Lowerer, expression: ts.NewExpression): IrExpr | null {
  const constructor = expression.expression;
  if (!isWorkerConstructor(lowerer.program, constructor)) return null;
  const args = expression.arguments?.nodes ?? [];
  if (args.length < 1 || args.length > 2 || args.some(ts.isSpreadElement)) {
    lowerer.noLowering(
      "Worker constructor arguments",
      expression,
      "use new Worker(filename, options?)",
    );
  }
  const filename = args[0]!;
  const path = workerModulePath(lowerer.program, filename);
  if (path !== null) return lowerStaticWorkerNew(lowerer, expression, path, args);
  return lowerBoundedWorkerNew(lowerer, expression, filename, args);
}

/** The checks every Worker construction shares: an island a worker thread
 * may not reach (SC8012), the targets that cannot host a thread, foreign
 * native callbacks, and the V8 heap fields the runtime refuses. */
function refuseWorkerShape(
  lowerer: Lowerer,
  expression: ts.NewExpression,
  entryPaths: readonly string[],
  args: readonly ts.Expression[],
): void {
  if (lowerer.nodeIslands !== null) {
    for (const path of entryPaths)
      if (isIslandProgramModule(lowerer.nodeIslands, workerSourcePath(path)))
        lowerer.refuseIslandWorkerUse(expression);
  }
  if (lowerer.targetPlatform === "wasi") {
    lowerer.noLowering(
      "Worker execution in this target",
      expression,
      "use a native static executable",
    );
  }
  if (
    lowerer.ffiImports.some((entry) =>
      entry.params.some(
        (parameter) => isFfiCallbackParam(parameter) && parameter.callback.invoke === "foreign",
      ),
    )
  ) {
    lowerer.noLowering(
      "workers with foreign-thread native callbacks",
      expression,
      "native callbacks in worker executables must run on their owning script thread",
    );
  }
  refuseHeapLimits(lowerer, args[1]);
}

/** The worker root a compiled entry path names, or undefined when the path
 * is not part of the compiled program. */
function workerRootOf(lowerer: Lowerer, path: string): number | undefined {
  return lowerer.workerTargetIdByPath.get(tsgoPath(resolve(workerSourcePath(path))));
}

function workerUndefinedOptions(loc: SrcLoc): IrExpr {
  return {
    kind: "dynFrom",
    value: { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc },
    type: DYN,
    loc,
  };
}

/** `worker.new(root, filename, options)`. */
function workerCreate(root: number, path: string, options: IrExpr, loc: SrcLoc): IrExpr {
  return {
    kind: "libCall",
    fn: "worker.new",
    args: [
      { kind: "numLit", value: root, type: F64, loc },
      { kind: "strLit", value: path, type: STRING, loc },
      options,
    ],
    type: DYN,
    loc,
  };
}

/** A literal (or statically folded) entry: the single root it names. */
function lowerStaticWorkerNew(
  lowerer: Lowerer,
  expression: ts.NewExpression,
  path: string,
  args: readonly ts.Expression[],
): IrExpr {
  const root = workerRootOf(lowerer, path);
  if (root === undefined) {
    lowerer.noLowering(
      "this Worker entry point",
      expression,
      "the worker entry must resolve to a statically compiled source file",
    );
  }
  refuseWorkerShape(lowerer, expression, [path], args);
  lowerer.usesWorkers = true;
  // This Worker can run compiled code on another thread: the program's own
  // mutable storage is thread-local (ir.ts workerThreads).
  lowerer.workerThreads = true;
  const loc = locOf(expression);
  const options = args[1] ? lowerer.lowerExprExpecting(args[1], DYN) : workerUndefinedOptions(loc);
  const create = workerCreate(root, path, options, loc);
  if (!capturesStdio(args[1])) return create;
  return workerStdioSequence(create, loc);
}

/** The native arms a computed entry names (wave2 §4.2): every bounded value
 * that resolves to a compiled file. A bounded value with no compiled file —
 * and the Top residual — takes the run-time ERR_SCRIPTC_WORKER_ENTRY arm. */
function boundedWorkerArms(
  lowerer: Lowerer,
  filename: ts.Expression,
): { path: string; root: number }[] {
  const bound = boundLoadValues(lowerer.specifierBoundContext(), filename);
  if (bound.kind === "top") return [];
  const arms: { path: string; root: number }[] = [];
  for (const value of bound.values) {
    const path = workerEntryValuePath(value);
    if (path === null || arms.some((arm) => arm.path === path)) continue;
    const root = workerRootOf(lowerer, path);
    if (root !== undefined) arms.push({ path, root });
  }
  return arms;
}

/** A computed entry the build can bound: a selector over the native arms on
 * Node's normalized path, with the residual arm throwing by name. */
function lowerBoundedWorkerNew(
  lowerer: Lowerer,
  expression: ts.NewExpression,
  filename: ts.Expression,
  args: readonly ts.Expression[],
): IrExpr {
  const arms = boundedWorkerArms(lowerer, filename);
  if (arms.length === 0) {
    lowerer.noLowering(
      "this Worker entry point",
      filename,
      "the worker entry must resolve to a statically compiled source file",
    );
  }
  refuseWorkerShape(
    lowerer,
    expression,
    arms.map((arm) => arm.path),
    args,
  );
  lowerer.usesWorkers = true;
  lowerer.workerThreads = true;
  const loc = locOf(expression);
  const entry = lowerer.declareHiddenLocal("%workerEntry", DYN);
  const entryPath = lowerer.declareHiddenLocal("%workerEntryPath", STRING);
  const options = lowerer.declareHiddenLocal("%workerOptions", DYN);
  const entryRef = (): IrExpr => varRef(entry.id, DYN, loc);
  const pathRef = (): IrExpr => varRef(entryPath.id, STRING, loc);
  // Node takes the filename as a string OR a URL: the selector compares the
  // path Node would load, so a URL value converts through fileURLToPath.
  const resolvedPath: IrExpr = {
    kind: "ternary",
    cond: { kind: "dynTest", test: "string", value: entryRef(), type: BOOL, loc },
    then: { kind: "dynCheck", value: entryRef(), type: STRING, loc },
    else_: {
      kind: "libCall",
      fn: "url.fileURLToPathChecked",
      args: [entryRef()],
      type: STRING,
      loc,
    },
    type: STRING,
    loc,
  };
  let result: IrExpr = {
    kind: "libCall",
    fn: "error.nodeThrow",
    args: [
      { kind: "numLit", value: 0, type: F64, loc },
      { kind: "strLit", value: "ERR_SCRIPTC_WORKER_ENTRY", type: STRING, loc },
      {
        kind: "strConcat",
        left: { kind: "strLit", value: "the Worker entry point '", type: STRING, loc },
        right: {
          kind: "strConcat",
          left: pathRef(),
          right: {
            kind: "strLit",
            value: "' is not a statically compiled source file",
            type: STRING,
            loc,
          },
          type: STRING,
          loc,
        },
        type: STRING,
        loc,
      },
    ],
    type: DYN,
    loc,
  };
  for (let i = arms.length - 1; i >= 0; i--) {
    const arm = arms[i]!;
    result = {
      kind: "ternary",
      cond: {
        kind: "strEq",
        negated: false,
        // Node resolves a string filename before it loads it, so
        // `/dir/./worker.ts` and `/dir/sub/../worker.ts` name the arm's
        // file too (a URL's path arrives without dot segments).
        left: { kind: "libCall", fn: "path.normalize", args: [pathRef()], type: STRING, loc },
        right: { kind: "strLit", value: arm.path, type: STRING, loc },
        type: BOOL,
        loc,
      },
      then: workerCreate(arm.root, arm.path, varRef(options.id, DYN, loc), loc),
      else_: result,
      type: DYN,
      loc,
    };
  }
  // Both arguments are evaluated before the constructor reads either, as in
  // Node: a filename the constructor rejects (a URL that is not a file URL)
  // throws after the options expression has run, not instead of it.
  const stmts: IrStmt[] = [
    {
      kind: "varDecl",
      localId: entry.id,
      init: lowerer.lowerExprExpecting(filename, DYN),
      loc,
    },
    {
      kind: "varDecl",
      localId: options.id,
      init: args[1] ? lowerer.lowerExprExpecting(args[1], DYN) : workerUndefinedOptions(loc),
      loc,
    },
    { kind: "varDecl", localId: entryPath.id, init: resolvedPath, loc },
  ];
  if (capturesStdio(args[1])) {
    stmts.unshift({
      kind: "exprStmt",
      expr: { kind: "libCall", fn: "stream.workerStdio", args: [], type: VOID, loc },
      loc,
    });
  }
  return { kind: "seqExpr", stmts, result, type: DYN, loc };
}

/** `create` after the worker-stdio capture: the streams unit is entered
 * before the worker starts. */
export function workerStdioSequence(create: IrExpr, loc: SrcLoc): IrExpr {
  return {
    kind: "seqExpr",
    stmts: [
      {
        kind: "exprStmt",
        expr: { kind: "libCall", fn: "stream.workerStdio", args: [], type: VOID, loc },
        loc,
      },
    ],
    result: create,
    type: DYN,
    loc,
  };
}

/** True when the options are not a literal, or a literal whose stdout,
 * stderr or stdin member is not the literal false: worker.stdout,
 * worker.stderr and worker.stdin then need the stream unit. */
function capturesStdio(options: ts.Expression | undefined): boolean {
  if (!options) return false;
  if (!ts.isObjectLiteralExpression(options)) return true;
  return options.properties.nodes.some((option) => {
    if (ts.isSpreadAssignment(option)) return true;
    if (!option.name) return false;
    const name = propertyNameText(option.name);
    if (name !== "stdout" && name !== "stderr" && name !== "stdin") return name === undefined;
    return !(
      ts.isPropertyAssignment(option) && option.initializer.kind === ts.SyntaxKind.FalseKeyword
    );
  });
}

const HEAP_LIMITS = new Set([
  "maxOldGenerationSizeMb",
  "maxYoungGenerationSizeMb",
  "codeRangeSizeMb",
]);

/** resourceLimits' V8 heap fields, when an options literal spells them with
 * numbers. A compiled program has one heap for every thread, so a heap limit
 * cannot be enforced: requesting one is refused here, and the runtime
 * refuses the same request when the options object is not a literal. A
 * limit the program does not ask for stays unset, and `worker.resourceLimits`
 * reports it as Node does (-1). */
function refuseHeapLimits(lowerer: Lowerer, options: ts.Expression | undefined): void {
  if (!options || !ts.isObjectLiteralExpression(options)) return;
  for (const option of options.properties.nodes) {
    if (!ts.isPropertyAssignment(option) || propertyNameText(option.name) !== "resourceLimits")
      continue;
    if (!ts.isObjectLiteralExpression(option.initializer)) continue;
    for (const limit of option.initializer.properties.nodes) {
      if (!ts.isPropertyAssignment(limit)) continue;
      const name = propertyNameText(limit.name);
      if (name === undefined || !HEAP_LIMITS.has(name)) continue;
      const type = lowerer.checker.getTypeAtLocation(limit.initializer);
      if (!(type.flags & ts.TypeFlags.NumberLike)) continue;
      lowerer.noLowering(
        `Worker resourceLimits.${name}`,
        limit,
        "worker threads share the process heap, so a heap limit cannot be enforced; resourceLimits supports stackSizeMb",
      );
    }
  }
}

function propertyNameText(name: ts.PropertyName): string | undefined {
  return ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : undefined;
}

/** True when `node`'s type is worker_threads' `name` class (also reached
 * through its global). */
export function isWorkerThreadsClass(lowerer: Lowerer, node: ts.Expression, name: string): boolean {
  const t = lowerer.checker.getTypeAtLocation(node);
  const sym = t.getSymbol();
  if (sym === undefined || ts.symbolName(sym) !== name) return false;
  return sym.declarations.some((d) => {
    if (!ts.isClassDeclaration(d) && !ts.isInterfaceDeclaration(d)) return false;
    if (!lowerer.isStdlibFile(ts.getSourceFileOfNode(d))) return false;
    let up: ts.Node | undefined = d.parent;
    while (up) {
      if (ts.isModuleDeclaration(up) && ts.isStringLiteral(up.name))
        return up.name.text === "worker_threads" || up.name.text === "node:worker_threads";
      up = up.parent;
    }
    /* The globals are the same classes: the fallback declares them beside
     * the module files, which load only when the program imports them. */
    return (
      (name === "MessageChannel" || name === "MessagePort" || name === "BroadcastChannel") &&
      isFallbackDtsPath(ts.getSourceFileOfNode(d).fileName)
    );
  });
}

/** new MessageChannel(): { port1, port2 }, two entangled MessagePorts. */
export function lowerMessageChannelNew(
  lowerer: Lowerer,
  expression: ts.NewExpression,
): IrExpr | null {
  if (!isWorkerThreadsClass(lowerer, expression, "MessageChannel")) return null;
  if ((expression.arguments?.nodes ?? []).length > 0) {
    lowerer.noLowering(
      "MessageChannel constructor arguments",
      expression,
      "use new MessageChannel()",
    );
  }
  if (lowerer.targetPlatform === "wasi") {
    lowerer.noLowering(
      "MessageChannel in this target",
      expression,
      "use a native static executable",
    );
  }
  lowerer.usesWorkers = true;
  const loc = locOf(expression);
  /* The ports' EventTarget side dispatches through the event target unit's
   * table, which the program installs before the channel opens. */
  return {
    kind: "seqExpr",
    stmts: [
      {
        kind: "exprStmt",
        expr: { kind: "libCall", fn: "event.broadcastInstall", args: [], type: VOID, loc },
        loc,
      },
    ],
    result: { kind: "libCall", fn: "worker.channel", args: [], type: DYN, loc },
    type: DYN,
    loc,
  };
}

/** new MessagePort(): Node's constructor exists but throws
 * ERR_CONSTRUCT_CALL_INVALID ("Constructor cannot be called") after its
 * arguments evaluate. */
export function lowerMessagePortNew(lowerer: Lowerer, expression: ts.NewExpression): IrExpr | null {
  if (!isWorkerThreadsClass(lowerer, expression, "MessagePort")) return null;
  if (lowerer.targetPlatform === "wasi") {
    lowerer.noLowering("MessagePort in this target", expression, "use a native static executable");
  }
  /* The refusal lives in the worker events unit, which the call links. */
  lowerer.usesWorkers = true;
  const loc = locOf(expression);
  const elems: IrExpr[] = [];
  for (const arg of expression.arguments?.nodes ?? []) {
    if (ts.isSpreadElement(arg)) {
      lowerer.noLowering("MessagePort constructor with a spread argument", expression);
      break;
    }
    elems.push(lowerer.lowerExprExpecting(arg, DYN));
  }
  return {
    kind: "libCall",
    fn: "worker.portConstruct",
    args: [{ kind: "dynArrLit", elems, type: DYN, loc }],
    type: DYN,
    loc,
  };
}

/** receiveMessageOnPort(port): { message } or undefined. */
export function lowerReceiveMessageOnPort(lowerer: Lowerer, call: ts.CallExpression): IrExpr {
  const args = call.arguments.nodes;
  if (args.length > 1 || args.some(ts.isSpreadElement)) {
    lowerer.noLowering(`receiveMessageOnPort with ${args.length} arguments`, call);
  }
  lowerer.usesWorkers = true;
  const loc = locOf(call);
  const port: IrExpr = args[0]
    ? lowerer.lowerExprExpecting(args[0], DYN)
    : {
        kind: "dynFrom",
        value: { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc },
        type: DYN,
        loc,
      };
  return {
    kind: "libCall",
    fn: "worker.receiveMessageOnPort",
    args: [port],
    type: DYN,
    loc,
  };
}

/** new BroadcastChannel(name): the EventTarget unit's half installs
 * first, then the channel opens (the name converts at runtime). */
export function lowerBroadcastChannelNew(
  lowerer: Lowerer,
  expression: ts.NewExpression,
): IrExpr | null {
  if (!isWorkerThreadsClass(lowerer, expression, "BroadcastChannel")) return null;
  const args = expression.arguments?.nodes ?? [];
  if (args.length > 1 || args.some(ts.isSpreadElement)) {
    lowerer.noLowering(
      `BroadcastChannel constructor with ${args.length} arguments`,
      expression,
      "use new BroadcastChannel(name)",
    );
  }
  if (lowerer.targetPlatform === "wasi") {
    lowerer.noLowering(
      "BroadcastChannel in this target",
      expression,
      "use a native static executable",
    );
  }
  lowerer.usesWorkers = true;
  const loc = locOf(expression);
  return {
    kind: "seqExpr",
    stmts: [
      {
        kind: "exprStmt",
        expr: { kind: "libCall", fn: "event.broadcastInstall", args: [], type: VOID, loc },
        loc,
      },
    ],
    result: {
      kind: "libCall",
      fn: "worker.broadcastChannel",
      args: [
        {
          kind: "dynArrLit",
          elems: args.map((a) => lowerer.lowerExprExpecting(a, DYN)),
          type: DYN,
          loc,
        },
      ],
      type: DYN,
      loc,
    },
    type: DYN,
    loc,
  };
}

/** setEnvironmentData(key, value?) and getEnvironmentData(key): this
 * thread's map, cloned into each Worker it constructs. */
export function lowerEnvironmentData(
  lowerer: Lowerer,
  call: ts.CallExpression,
  member: "setEnvironmentData" | "getEnvironmentData",
): IrExpr {
  const args = call.arguments.nodes;
  const arity = member === "setEnvironmentData" ? 2 : 1;
  if (args.length > arity || args.some(ts.isSpreadElement)) {
    lowerer.noLowering(`${member} with ${args.length} arguments`, call);
  }
  if (lowerer.targetPlatform === "wasi") {
    lowerer.noLowering(`${member} in this target`, call, "use a native static executable");
  }
  lowerer.usesWorkers = true;
  const loc = locOf(call);
  const lowered: IrExpr[] = [];
  for (let i = 0; i < arity; i++) {
    lowered.push(
      args[i]
        ? lowerer.lowerExprExpecting(args[i]!, DYN)
        : {
            kind: "dynFrom",
            value: { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc },
            type: DYN,
            loc,
          },
    );
  }
  return {
    kind: "libCall",
    fn: member === "setEnvironmentData" ? "worker.setEnvironmentData" : "worker.getEnvironmentData",
    args: lowered,
    type: member === "setEnvironmentData" ? VOID : DYN,
    loc,
  };
}

/** postMessageToThread(threadId, value[, transferList][, timeout]): the
 * promise the destination thread's 'workerMessage' listeners settle. */
export function lowerPostMessageToThread(lowerer: Lowerer, call: ts.CallExpression): IrExpr {
  const args = call.arguments.nodes;
  if (args.length > 4 || args.some(ts.isSpreadElement)) {
    lowerer.noLowering(`postMessageToThread with ${args.length} arguments`, call);
  }
  if (lowerer.targetPlatform === "wasi") {
    lowerer.noLowering(
      "postMessageToThread in this target",
      call,
      "use a native static executable",
    );
  }
  lowerer.usesWorkers = true;
  const transferList = args[2];
  const transferIsTimeout =
    transferList !== undefined &&
    (lowerer.typeOf(transferList).flags & ts.TypeFlags.NumberLike) !== 0;
  if (!transferIsTimeout && transferArgMayCarryBuffer(lowerer, transferList))
    lowerer.buffersMutable = true;
  const loc = locOf(call);
  const lowered: IrExpr[] = [];
  for (let i = 0; i < 4; i++) {
    lowered.push(
      args[i]
        ? lowerer.lowerExprExpecting(args[i]!, DYN)
        : {
            kind: "dynFrom",
            value: { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc },
            type: DYN,
            loc,
          },
    );
  }
  return {
    kind: "libCall",
    fn: "worker.postMessageToThread",
    args: lowered,
    type: { kind: "promise", inner: VOID },
    loc,
  };
}

/** markAsUncloneable(value): structuredClone and postMessage then throw
 * DataCloneError for the value (scr_json.c). It needs no worker runtime. */
export function lowerUncloneable(lowerer: Lowerer, call: ts.CallExpression): IrExpr {
  const args = call.arguments.nodes;
  if (args.length > 1 || args.some(ts.isSpreadElement)) {
    lowerer.noLowering(`markAsUncloneable with ${args.length} arguments`, call);
  }
  const loc = locOf(call);
  const value: IrExpr = args[0]
    ? lowerer.lowerExprExpecting(args[0], DYN)
    : {
        kind: "dynFrom",
        value: { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc },
        type: DYN,
        loc,
      };
  return { kind: "libCall", fn: "dyn.markUncloneable", args: [value], type: VOID, loc };
}

/** markAsUntransferable(value) and isMarkedAsUntransferable(value): marks
 * kept by this thread (an ArrayBuffer's on its storage). */
export function lowerUntransferable(
  lowerer: Lowerer,
  call: ts.CallExpression,
  member: "markAsUntransferable" | "isMarkedAsUntransferable",
): IrExpr {
  const args = call.arguments.nodes;
  if (args.length > 1 || args.some(ts.isSpreadElement)) {
    lowerer.noLowering(`${member} with ${args.length} arguments`, call);
  }
  if (lowerer.targetPlatform === "wasi") {
    lowerer.noLowering(`${member} in this target`, call, "use a native static executable");
  }
  lowerer.usesWorkers = true;
  const loc = locOf(call);
  const value: IrExpr = args[0]
    ? lowerer.lowerExprExpecting(args[0], DYN)
    : {
        kind: "dynFrom",
        value: { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc },
        type: DYN,
        loc,
      };
  return member === "markAsUntransferable"
    ? { kind: "libCall", fn: "worker.markUntransferable", args: [value], type: VOID, loc }
    : { kind: "libCall", fn: "worker.isMarkedUntransferable", args: [value], type: BOOL, loc };
}
