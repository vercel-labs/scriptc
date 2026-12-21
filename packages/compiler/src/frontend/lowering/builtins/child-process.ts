import { lowerOptionalEnvOption } from "./environment.js";
import {
  boolLit,
  dynUndefinedExpr,
  helperLoc,
  nodeThrowExpr,
  numLit,
  strLit,
  varRef,
} from "../../../ir/build.js";
import { isDynUndefined } from "../../../ir/runtime-features.js";
import { keyedHelperName } from "../stable-names.js";
import { InternalCompilerError } from "../../../errors.js";
import { resolve } from "node:path";
import * as ts from "../../ts7/adapter.js";
import { withoutParenthesesTypeWrappers } from "../../outer-expressions.js";
import { newFnCtx, type Lowerer } from "../lowerer.js";
import { locOf } from "../../program.js";
import { conditionalSpreadOf } from "../expressions/object-literals.js";
import { isSafeToDiscard } from "../expressions/evaluation-safety.js";
import {
  BOOL,
  CHILD_T,
  DYN,
  F64,
  type IrExpr,
  type IrLocal,
  type IrParam,
  type IrStmt,
  type IrType,
  SPAWNRES_T,
  STRING,
  type SrcLoc,
  UNDEFINED_T,
  VOID,
  isUnitType,
  arrayOf,
  funcOf,
  typeKey,
} from "../../../ir/ir.js";
import { staticForkModulePath } from "../../fork-target.js";
import { resolveWorkerEntrySource } from "../../resolve.js";
import { tsgoPath } from "../../dts-paths.js";
import { isPureReadShape, lowerBuiltinOptionalDefault, optionMember } from "./arguments.js";
import { knownBufEncoding } from "../containers/bytes.js";

/** The child-process args list: one string[] value. An omitted list
 * completes to an empty literal (Node's default); an array LITERAL
 * builds element-wise (its contextual type is the optional parameter's
 * `string[] | undefined`, which the generic literal path cannot map —
 * the Set-seed situation exactly); everything else lowers as itself. */
export function lowerChildArgsArg(
  lowerer: Lowerer,
  node: ts.Expression | undefined,
  loc: SrcLoc,
): IrExpr {
  if (!node) return { kind: "arrayLit", elems: [], type: arrayOf(STRING), loc };
  if (ts.isArrayLiteralExpression(node) && !node.elements.nodes.some(ts.isSpreadElement)) {
    const elems = node.elements.nodes.map((el) => lowerer.lowerExprExpecting(el, STRING));
    return { kind: "arrayLit", elems, type: arrayOf(STRING), loc: locOf(node) };
  }
  return lowerer.lowerExprExpecting(node, arrayOf(STRING));
}

/** Where Node's `file` or `command` sits in a launch's arguments: 0, the
 * command argument is the file and the list its arguments; 1, the
 * /bin/sh -c launch of exec and execSync, whose list holds the command;
 * 2, the same launch for execFile with shell: true, whose list holds
 * Node's file; 3, fork, whose first argument is the module to start, not
 * a file, and whose list follows the module path in what Node spawns. */
export type ChildLaunchForm = 0 | 1 | 2 | 3;

/** A capturing launch's own `maxBuffer` (without one the runtime applies
 * Node's 1 MiB default). cp.maxBuffer validates it as validateMaxBuffer
 * does (ERR_OUT_OF_RANGE for a negative or NaN value); `arm` also makes it
 * the limit of the next capture, which is the launch. The promisified
 * forms arm inside their helper and only validate at the call. `sync`
 * names the order of Node's checks: spawnSync validates the limit after
 * normalizeSpawnArguments has checked the launch's values; execFile
 * validates it before spawn checks them, and exec checks its command
 * before it calls execFile. */
export interface ChildMaxBuffer {
  value: IrExpr;
  arm: boolean;
  sync: boolean;
}

/** One evaluation of a launch, for the order the source gives them: an
 * argument of the launch by its index, "limit" for a `maxBuffer` that is
 * not one of the arguments, or `effect`: the value of an option the launch
 * does not read (`windowsHide`), which runs where its member sits. */
export type ChildEvalStep = number | "limit" | { effect: IrExpr };

/** The limit of a launch that arms its own capture, or none. */
export function armedMaxBuffer(value: IrExpr | null, sync: boolean): ChildMaxBuffer | undefined {
  return value === null ? undefined : { value, arm: true, sync };
}

/** Node's `input` member for a CHECKED-DYNAMIC value (an `any`/`unknown`
 * member). Node moves a truthy input into stdio[0] and leaves a falsy one
 * absent — `""`, 0, NaN, false, null and undefined all pipe no input — so
 * the rule is truthiness, not nullishness; a truthy value that is not a
 * string throws Node's ERR_INVALID_ARG_TYPE under the "options.stdio[0]"
 * name. (A truthy view is accepted by Node; the byte-input form adds that
 * arm.)
 *
 * The returned statements read the member ONCE into hidden locals — the
 * caller emits them where the member sits, so its side effects run in
 * Node's option order. `check` is the type refusal: Node raises it only
 * after every other option is known (and after the file, argument, cwd,
 * shell, environment and maxBuffer checks), so the caller passes it to
 * withChildArgsCheck, which emits it after those checks and before the
 * launch. */
export function lowerDynamicInput(
  lowerer: Lowerer,
  node: ts.Expression,
  read: IrExpr,
  loc: SrcLoc,
): { stmts: IrStmt[]; input: IrExpr; hasInput: IrExpr; check: IrStmt } {
  const value = lowerer.declareHiddenLocal("%dynInputValue", read.type);
  const present = lowerer.declareHiddenLocal("%dynInputPresent", BOOL);
  const text = lowerer.declareHiddenLocal("%dynInputText", STRING);
  const valueRef = (): IrExpr => varRef(value.id, read.type, loc);
  const isString = (negated: boolean): IrExpr => ({
    kind: "dynTest",
    test: "string",
    value: valueRef(),
    type: BOOL,
    loc,
    ...(negated ? { negated: true as const } : {}),
  });
  return {
    stmts: [
      { kind: "varDecl", localId: value.id, init: read, loc },
      {
        kind: "varDecl",
        localId: present.id,
        init: { kind: "dynTest", test: "truthy", value: valueRef(), type: BOOL, loc },
        loc,
      },
      {
        kind: "varDecl",
        localId: text.id,
        init: {
          kind: "ternary",
          cond: isString(false),
          then: lowerer.coerceInto(node, valueRef(), STRING),
          else_: { kind: "strLit", value: "", type: STRING, loc },
          type: STRING,
          loc,
        },
        loc,
      },
    ],
    input: varRef(text.id, STRING, loc),
    hasInput: varRef(present.id, BOOL, loc),
    check: {
      kind: "if",
      cond: {
        kind: "logical",
        op: "&&",
        left: varRef(present.id, BOOL, loc),
        right: isString(true),
        type: BOOL,
        loc,
      },
      then: [
        {
          kind: "exprStmt",
          expr: {
            kind: "libCall",
            fn: "error.propTypeThrow",
            args: [
              strLit("options.stdio[0]", loc),
              strLit("of type string or an instance of Buffer, TypedArray, or DataView", loc),
              valueRef(),
            ],
            type: VOID,
            loc,
          },
          loc,
        },
      ],
      else_: null,
      loc,
    },
  };
}

/** Node checks what a child launch hands to the operating system before
 * it starts a process (normalizeSpawnArguments and normalizeExecArgs): a
 * NUL in the file or command, an argument, `cwd` or an environment key or
 * value, or an empty file, throws ERR_INVALID_ARG_VALUE. The launch's
 * arguments are evaluated first, in their order, into hidden locals; the
 * may-throw cp.checkArgs call reads them; the launch follows. `launch`
 * starts with the command and the argument list; `options` picks the
 * `cwd` and environment-pairs arguments it carries, if any, and names a
 * capturing launch's `maxBuffer`. A launch whose checked values are all
 * literals that pass gets no check.
 *
 * The limit shares the evaluated arguments, so a capture one of them runs
 * has finished before the limit is armed, and it is armed last: a check
 * that throws leaves no limit behind for another capture. Its own value is
 * evaluated with the arguments, before any check. Where both the limit and
 * a value can be refused, the checks run in Node's order.
 *
 * `sourceOrder` is the order in which the source evaluates what the launch
 * reads: its arguments by index, and "limit" for a limit that is not one of
 * them. An options literal evaluates its members as written, so a limit
 * written before `cwd` is evaluated before it, and the options before a
 * callback that follows them. It applies when the limit has an evaluation
 * of its own (anything but a number literal) or the order holds an
 * `effect`; a launch with neither keeps the order of its arguments. */
export function withChildArgsCheck(
  lowerer: Lowerer,
  launch: Extract<IrExpr, { kind: "libCall" | "call" }>,
  form: ChildLaunchForm,
  options: (args: readonly IrExpr[]) => {
    cwd?: IrExpr | undefined;
    envPairs?: IrExpr | undefined;
    maxBuffer?: ChildMaxBuffer | undefined;
  },
  loc: SrcLoc,
  sourceOrder?: readonly ChildEvalStep[],
  /** Rewrites the launch's arguments from the held ones, after every
   * evaluation step and every check: the runtime-`shell` form picks the
   * command and argv at run time while the checks still see the file and
   * its list. */
  adaptArgs?: (args: readonly IrExpr[]) => readonly IrExpr[],
  /** The derived shell path of the runtime-`shell` form: Node checks it for
   * an embedded NUL under the option's own name, between the working
   * directory and the environment. */
  shellPath?: IrExpr,
  /** Checks Node raises only once every other option is known, after the
   * file, argument, cwd, shell, environment and maxBuffer checks and before
   * the launch — the captured-stdin value's stdio[0] type refusal. */
  beforeLaunch?: readonly IrStmt[],
): IrExpr {
  const passes = (e: IrExpr | undefined, mayBeEmpty: boolean): boolean =>
    e === undefined ||
    (e.kind === "strLit" && !e.value.includes("\0") && (mayBeEmpty || e.value !== ""));
  const allPass = (e: IrExpr | undefined): boolean =>
    e === undefined || (e.kind === "arrayLit" && e.elems.every((elem) => passes(elem, true)));
  const cmd = launch.args[0]!;
  const list = launch.args[1]!;
  const given = options(launch.args);
  const fileAndArgsPass =
    form === 0
      ? passes(cmd, false) && allPass(list)
      : form === 3
        ? allPass(list)
        : list.kind === "arrayLit" && list.elems[1] !== undefined && passes(list.elems[1], false);
  const optionsPass = passes(given.cwd, true) && allPass(given.envPairs);
  // A literal limit in range cannot be refused; it is still armed.
  const limitPasses =
    given.maxBuffer === undefined ||
    (given.maxBuffer.value.kind === "numLit" && given.maxBuffer.value.value >= 0);
  const limited = given.maxBuffer !== undefined && (given.maxBuffer.arm || !limitPasses);
  const effects = sourceOrder !== undefined && sourceOrder.some((step) => typeof step === "object");
  // Literals and function literals have no evaluation to order, and a
  // function-typed local read is the callback itself.
  const evaluates = (arg: IrExpr): boolean =>
    !(
      arg.kind === "numLit" ||
      arg.kind === "strLit" ||
      arg.kind === "boolLit" ||
      arg.kind === "closure" ||
      (arg.kind === "varRef" && arg.type.kind === "func")
    );
  // The source's own order among the launch's option arguments matters
  // only when two of them can be reordered observably: argument order and
  // source order differ in nothing a program can see below that. Every
  // argument after the command and its list counts — spawnSync's third is
  // its timeout — and a callback literal has no evaluation of its own.
  const ordered =
    sourceOrder !== undefined &&
    (effects ||
      (given.maxBuffer !== undefined && given.maxBuffer.value.kind !== "numLit") ||
      sourceOrder.filter(
        (step) => typeof step === "number" && step > 1 && evaluates(launch.args[step]!),
      ).length > 1);
  if (
    fileAndArgsPass &&
    optionsPass &&
    !limited &&
    !ordered &&
    shellPath === undefined &&
    (beforeLaunch === undefined || beforeLaunch.length === 0)
  )
    return launch;
  const stmts: IrStmt[] = [];
  const hold = (value: IrExpr): IrExpr => {
    const local = lowerer.declareHiddenLocal("%childArg", value.type);
    stmts.push({ kind: "varDecl", localId: local.id, init: value, loc });
    return varRef(local.id, value.type, loc);
  };
  // A limit that is not an argument of the launch is evaluated at its own
  // step. (One that is an argument is evaluated as that argument.)
  const ownLimit =
    limited && given.maxBuffer !== undefined && !launch.args.includes(given.maxBuffer.value)
      ? given.maxBuffer.value
      : undefined;
  const steps: ChildEvalStep[] = [];
  if (sourceOrder !== undefined && ordered) {
    // A member written twice keeps its last place, as its last value is
    // the one the launch reads.
    sourceOrder.forEach((step, at) => {
      if (sourceOrder.lastIndexOf(step) === at) steps.push(step);
    });
  }
  for (let i = 0; i < launch.args.length; i++) if (!steps.includes(i)) steps.push(i);
  if (!steps.includes("limit")) steps.push("limit");
  const args: IrExpr[] = [...launch.args];
  let ownLimitHeld: IrExpr | undefined;
  steps.forEach((step, at) => {
    if (typeof step === "object") {
      stmts.push({ kind: "exprStmt", expr: step.effect, loc });
    } else if (step !== "limit") {
      const arg = launch.args[step]!;
      if (evaluates(arg)) args[step] = hold(arg);
    } else if (ownLimit !== undefined) {
      // A local read is held only where a later evaluation could assign
      // the local: Node has the limit's value before it evaluates those.
      const followed = steps
        .slice(at + 1)
        .some(
          (later) =>
            typeof later === "object" || (later !== "limit" && evaluates(launch.args[later]!)),
        );
      ownLimitHeld =
        ownLimit.kind === "numLit" || (ownLimit.kind === "varRef" && !followed)
          ? ownLimit
          : hold(ownLimit);
    }
  });
  const held = options(args);
  const noStrings = (): IrExpr => ({ kind: "arrayLit", elems: [], type: arrayOf(STRING), loc });
  const check = (
    checked: ChildLaunchForm,
    file: IrExpr,
    values: IrExpr,
    envPairs: IrExpr | undefined,
    cwd: IrExpr | undefined,
  ): IrStmt => ({
    kind: "exprStmt",
    expr: {
      kind: "libCall",
      fn: "cp.checkArgs",
      args: [numLit(checked, loc), file, values, envPairs ?? noStrings(), cwd ?? strLit("", loc)],
      type: VOID,
      loc,
    },
    loc,
  });
  const noPairs = (): IrExpr => ({ kind: "arrayLit", elems: [], type: arrayOf(STRING), loc });
  const checkAll = (): IrStmt =>
    check(form, form === 3 ? strLit("", loc) : args[0]!, args[1]!, held.envPairs, held.cwd);
  // Node's normalizeSpawnArguments order: the file and its arguments, then
  // the working directory, then the shell string, then the environment.
  const checkFileCwd = (): IrStmt =>
    check(form, form === 3 ? strLit("", loc) : args[0]!, args[1]!, noPairs(), held.cwd);
  // options.shell with an embedded NUL truncates the exec path, so Node
  // refuses it under the option's own name (ERR_INVALID_ARG_VALUE) before
  // the environment checks. Emitted here from existing runtime pieces, so
  // a program links against the same runtime pack as before.
  const checkShellNul = (): IrStmt => {
    const contains: IrExpr = {
      kind: "libCall",
      fn: "string.includes",
      args: [shellPath!, strLit("\0", loc)],
      type: BOOL,
      loc,
    };
    const quoted: IrExpr = {
      kind: "libCall",
      fn: "str.inspectQuoted",
      args: [shellPath!, boolLit(false, loc)],
      type: STRING,
      loc,
    };
    const message: IrExpr = {
      kind: "strConcat",
      left: strLit(
        "The property 'options.shell' must be a string without null bytes. Received ",
        loc,
      ),
      right: quoted,
      type: STRING,
      loc,
    };
    return {
      kind: "if",
      cond: contains,
      then: [
        {
          kind: "exprStmt",
          expr: {
            kind: "libCall",
            fn: "error.throwCoded",
            args: [numLit(1, loc), strLit("ERR_INVALID_ARG_VALUE", loc), message],
            type: VOID,
            loc,
          },
          loc,
        },
      ],
      else_: null,
      loc,
    };
  };
  const checkEnv = (): IrStmt =>
    check(0, strLit("x", loc), noPairs(), held.envPairs, strLit("", loc));
  const maxBufferCall = (value: IrExpr, arm: boolean): IrStmt => ({
    kind: "exprStmt",
    expr: {
      kind: "libCall",
      fn: "cp.maxBuffer",
      args: [value, boolLit(arm, loc)],
      type: VOID,
      loc,
    },
    loc,
  });
  // The limit is an option, and Node has every option's value before it
  // checks anything: an expression that changes the argument list has done
  // so when the list is checked. So its value was evaluated above, at its
  // step, before the checks, and they and the launch read the local.
  let limit = limited ? held.maxBuffer : undefined;
  if (limit !== undefined && ownLimitHeld !== undefined) limit = { ...limit, value: ownLimitHeld };
  // The captured-stdin refusal (beforeLaunch) runs where Node runs it: after
  // the file, argument, cwd, shell, environment and maxBuffer checks. The
  // limit is validated just before it and armed only after it passes, so a
  // refusal never leaves a limit behind for another capture.
  const preLaunch = beforeLaunch ?? [];
  const checkLimit = (): void => {
    if (limit !== undefined) stmts.push(maxBufferCall(limit.value, false));
  };
  const armLimit = (): void => {
    if (limit !== undefined && limit.arm) stmts.push(maxBufferCall(limit.value, true));
  };
  const splitLimit = preLaunch.length > 0;
  if (shellPath !== undefined) {
    // The runtime-`shell` form always runs the checks, in Node's order: the
    // shell path is validated under "options.shell" after cwd and before the
    // environment, so a string carrying a NUL byte is refused instead of
    // truncating the exec path.
    stmts.push(checkFileCwd(), checkShellNul(), checkEnv());
    if (!splitLimit) {
      if (limit !== undefined) stmts.push(maxBufferCall(limit.value, limit.arm));
    } else {
      checkLimit();
      stmts.push(...preLaunch);
      armLimit();
    }
  } else if (limit === undefined) {
    // Reached with nothing to check only for an `effect`'s order.
    if (!(fileAndArgsPass && optionsPass)) stmts.push(checkAll());
    stmts.push(...preLaunch);
  } else if (fileAndArgsPass && optionsPass) {
    if (!splitLimit) stmts.push(maxBufferCall(limit.value, limit.arm));
    else {
      checkLimit();
      stmts.push(...preLaunch);
      armLimit();
    }
  } else if (limit.sync || limitPasses) {
    stmts.push(checkAll());
    if (!splitLimit) stmts.push(maxBufferCall(limit.value, limit.arm));
    else {
      checkLimit();
      stmts.push(...preLaunch);
      armLimit();
    }
  } else {
    // exec and execFile, callback or promisified, where the limit and a
    // launch value can both be refused. The limit is validated first and
    // armed after the last check.
    const value = limit.value;
    if (form === 1) {
      // exec: normalizeExecArgs checks the command, execFile the limit,
      // spawn the options. Form 3 with no list checks neither a file nor
      // an argument, which leaves the options.
      if (!fileAndArgsPass) stmts.push(check(1, args[0]!, args[1]!, undefined, undefined));
      stmts.push(maxBufferCall(value, false));
      if (!optionsPass) stmts.push(check(3, strLit("", loc), noStrings(), held.envPairs, held.cwd));
    } else {
      stmts.push(maxBufferCall(value, false), checkAll());
    }
    stmts.push(...preLaunch);
    if (limit.arm) stmts.push(maxBufferCall(value, true));
  }
  const result = { ...launch, args: [...(adaptArgs === undefined ? args : adaptArgs(args))] };
  return { kind: "seqExpr", stmts, result, type: launch.type, loc };
}

/** One entry of a stdio array read at the call: its string value, or null
 * for the nullish entry Node reads as the default "pipe". */
interface StdioEntry {
  value: string | null;
  node: ts.Expression;
}

const STDIO_NAMES: ReadonlySet<string> = new Set(["pipe", "ignore", "inherit", "overlapped"]);

/** A literal stdio array's entries, or null when an entry's value is not
 * known at the call. */
export function stdioLiteralEntries(
  lowerer: Lowerer,
  array: ts.ArrayLiteralExpression,
): StdioEntry[] | null {
  const entries: StdioEntry[] = [];
  for (const node of array.elements.nodes) {
    const t = lowerer.typeOf(node);
    if (t.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)) entries.push({ value: null, node });
    else if (t.isStringLiteralType()) entries.push({ value: t.value, node });
    else return null;
  }
  return entries;
}

/** Node's first refusal for a literal stdio array, or null when its shape is
 * one Node accepts. */
export type StdioVerdict =
  | { kind: "syncFork" }
  | { kind: "missingIpc" }
  | { kind: "onePipe" }
  | { kind: "invalidEntry"; index: number };

/** Node's reading of a literal stdio array: a fork's missing channel before
 * the arguments are checked, then getValidStdio's walk in entry order. */
export function stdioArrayVerdict(
  entries: readonly StdioEntry[],
  launch: { sync: boolean; fork: boolean },
): StdioVerdict | null {
  const namesIpc = entries.some((entry) => entry.value === "ipc");
  if (launch.fork && !namesIpc) return { kind: "missingIpc" };
  if (launch.sync) return namesIpc ? { kind: "syncFork" } : null;
  let sawIpc = false;
  for (const [index, entry] of entries.entries()) {
    if (entry.value === null) continue;
    if (entry.value === "ipc") {
      if (sawIpc) return { kind: "onePipe" };
      sawIpc = true;
      continue;
    }
    if (!STDIO_NAMES.has(entry.value)) return { kind: "invalidEntry", index };
  }
  return null;
}

/** The stdio array's entries, each evaluated once where the launch reads its
 * modes, and the mode the refused launch's slot carries. */
export function stdioEntryEval(
  lowerer: Lowerer,
  entries: readonly StdioEntry[],
  mode: number,
  loc: SrcLoc,
): { mode: IrExpr; read: (index: number) => IrExpr; pure: boolean } {
  const stmts: IrStmt[] = [];
  const reads: IrExpr[] = [];
  let pure = true;
  for (const [index, entry] of entries.entries()) {
    const value = lowerer.lowerExpr(entry.node);
    if (!isSafeToDiscard(value)) pure = false;
    const local = lowerer.declareHiddenLocal(`stdioEntry${index}`, value.type);
    stmts.push({ kind: "varDecl", localId: local.id, init: value, loc: locOf(entry.node) });
    reads.push(varRef(local.id, value.type, locOf(entry.node)));
  }
  return {
    mode: { kind: "seqExpr", stmts, result: numLit(mode, loc), type: F64, loc },
    read: (index) => reads[index]!,
    pure,
  };
}

/** Node's error for `verdict`, reading the entry it names. */
export function stdioRaise(
  verdict: StdioVerdict,
  read: (index: number) => IrExpr,
  loc: SrcLoc,
  type: IrType = VOID,
): IrExpr {
  switch (verdict.kind) {
    case "syncFork":
      return nodeThrowExpr(
        0,
        "ERR_IPC_SYNC_FORK",
        "IPC cannot be used with synchronous forks",
        type,
        loc,
      );
    case "missingIpc":
      return nodeThrowExpr(
        0,
        "ERR_CHILD_PROCESS_IPC_REQUIRED",
        "Forked processes must have an IPC channel, missing value 'ipc' in options.stdio",
        type,
        loc,
      );
    case "onePipe":
      return nodeThrowExpr(
        0,
        "ERR_IPC_ONE_PIPE",
        "Child process can have only one IPC pipe",
        type,
        loc,
      );
    case "invalidEntry":
      return { kind: "libCall", fn: "cp.stdioInvalid", args: [read(verdict.index)], type, loc };
  }
}

/** A stdio value whose TYPE is a union of supported literals — the
 * portable `stdio: process.platform === "win32" ? "ignore" : "pipe"` slot
 * and its variants — maps to its mode at run time. One interned helper per
 * mode table compares the value against each arm and returns that arm's
 * mode, so the slot expression is evaluated exactly once. `modes` is the
 * literal→mode table for the slot (or the scalar form). Null when the
 * value is not a union of supported literals. */
function stdioModeChain(
  lowerer: Lowerer,
  node: ts.Expression,
  modes: Readonly<Record<string, number>>,
): IrExpr | null {
  const t = lowerer.typeOf(node);
  if (!t.isUnionType()) return null;
  const names: string[] = [];
  for (const arm of ts.constituentTypes(t)) {
    if (!arm.isStringLiteralType() || !Object.hasOwn(modes, arm.value)) return null;
    if (!names.includes(arm.value)) names.push(arm.value);
  }
  if (names.length === 0) return null;
  const loc = locOf(node);
  const key = names.map((name) => `${name}=${modes[name]}`).join(",");
  let helper = lowerer.arrHofHelpers.get(`stdio.mode:${key}`);
  if (!helper) {
    const at = helperLoc(loc);
    helper = keyedHelperName(lowerer, "%stdio.mode", key);
    lowerer.arrHofHelpers.set(`stdio.mode:${key}`, helper);
    const value = varRef("m.0", STRING, at);
    const body: IrStmt[] = names.map((name) => ({
      kind: "if",
      cond: {
        kind: "strEq",
        negated: false,
        left: value,
        right: { kind: "strLit", value: name, type: STRING, loc: at },
        type: BOOL,
        loc: at,
      },
      then: [{ kind: "return", value: numLit(modes[name]!, at), loc: at }],
      else_: null,
      loc: at,
    }));
    // Every arm is covered, so the last arm's mode is the fallthrough.
    body.push({ kind: "return", value: numLit(modes[names[names.length - 1]!]!, at), loc: at });
    lowerer.liftedFns.push({
      name: helper,
      params: [{ localId: "m.0", name: "m", type: STRING }],
      returnType: F64,
      locals: [{ id: "m.0", name: "m", type: STRING, mutable: false }],
      body,
      loc: at,
    });
  }
  return {
    kind: "call",
    callee: helper,
    args: [lowerer.lowerExprExpecting(node, STRING)],
    type: F64,
    loc,
  };
}

/** An option Node reads on Windows only (`windowsHide`: no console window;
 * `windowsVerbatimArguments`: no argument quoting). On every other target
 * it is evaluated and has no effect, as in Node. `windowsVerbatimArguments`
 * changes what the child receives on Windows, and the runtime's launch has
 * no unquoted form, so there it is refused unless it is literally `false`.
 * `evaluate` takes a value whose evaluation can be observed (a call, a
 * getter) to run where the member sits; a form with no place for it (null)
 * refuses such a value by name instead of dropping it. A conditional whose
 * arms carry no value runs for its effect only, as the branches it is
 * (optionMemberEffect). */
export function windowsOnlyOption(
  lowerer: Lowerer,
  what: string,
  name: string,
  member: ts.Node,
  valueNode: ts.Expression,
  evaluate: ((value: IrExpr) => void) | null,
): void {
  if (
    name === "windowsVerbatimArguments" &&
    lowerer.targetPlatform === "win32" &&
    valueNode.kind !== ts.SyntaxKind.FalseKeyword
  ) {
    lowerer.noLowering(
      `${what} option 'windowsVerbatimArguments' on a Windows target`,
      member,
      "the native launch always quotes arguments: pass false, or leave the option out",
    );
  }
  const effect = optionMemberEffect(lowerer, valueNode);
  if (effect === null) return;
  if (evaluate === null) {
    lowerer.noLowering(
      `${what} option '${name}' with a value that must be evaluated`,
      member,
      "pass a literal or a plain binding (this form has no place to run the expression)",
    );
  }
  evaluate(effect);
}

/** True when an option member's evaluation carries no value of its own: a
 * conditional whose arms produce none (`flag ? noteA() : noteB()`, the
 * nullish option values Node reads as absent). Its value form would be a
 * void-valued ternary, which the IR cannot hold, so the member runs for its
 * effect only. */
export function optionMemberHasNoValue(lowerer: Lowerer, node: ts.Expression): boolean {
  const bare = withoutParenthesesTypeWrappers(node);
  return ts.isConditionalExpression(bare) && lowerer.irTypeOf(bare).kind === "void";
}

/** One option member's evaluation, to run where the member is written: the
 * value of an expression whose evaluation can be observed (a call, a
 * getter), or nothing (null) when there is none. Node evaluates every
 * member of the options literal before the launch reads it, so such an
 * expression still runs there, exactly once.
 *
 * A conditional whose arms carry no value — a nullish option value, as in
 * `encoding: flag ? noteA() : noteB()` over arms that return `undefined` —
 * has no value form to hand on: the IR has no void-valued ternary. Its
 * branches run for their effect only, where the member sits, so each arm
 * still evaluates exactly once and only the one the condition selects. */
export function optionMemberEffect(lowerer: Lowerer, node: ts.Expression): IrExpr | null {
  if (optionMemberHasNoValue(lowerer, node)) {
    const bare = withoutParenthesesTypeWrappers(node);
    const loc = locOf(bare);
    return {
      kind: "seqExpr",
      stmts: [lowerer.lowerExprStatement(bare)],
      result: numLit(0, loc),
      type: F64,
      loc,
    };
  }
  const value = lowerer.lowerExpr(node);
  return isSafeToDiscard(value) ? null : value;
}

/** The evaluations of an option member whose meaning the lowering takes from
 * its TYPE alone (a `stdio`, `encoding`, `killSignal` or `serialization`
 * literal type, a nullish value, fork's `execArgv`). Node evaluates every
 * member of the options literal where it is written, so an expression whose
 * evaluation can be observed (a call, a getter) still runs there, exactly
 * once: the caller schedules each returned value at the member's position.
 * An array literal's elements are lowered one by one, left to right, so a
 * tuple of literals stays free. Empty when nothing can be observed. */
export function optionMemberEffects(lowerer: Lowerer, node: ts.Expression): IrExpr[] {
  const bare = withoutParenthesesTypeWrappers(node);
  const members: ts.Expression[] = ts.isArrayLiteralExpression(bare)
    ? bare.elements.nodes
        .filter((el) => !ts.isOmittedExpression(el))
        .map((el) => (ts.isSpreadElement(el) ? el.expression : el))
    : [node];
  const effects: IrExpr[] = [];
  for (const member of members) {
    const effect = optionMemberEffect(lowerer, member);
    if (effect !== null) effects.push(effect);
  }
  return effects;
}

/** True when the args slot is statically empty (omitted, `undefined`, or an
 * empty array literal): the shape the shell forms accept. Node joins the
 * arguments unescaped and warns DEP0190 whenever a non-empty list meets
 * `shell: true`, and a native build has no warning channel to match it. */
function staticallyEmptyArgs(node: ts.Expression | undefined): boolean {
  if (!node) return true;
  const bare = withoutParenthesesTypeWrappers(node);
  if (ts.isIdentifier(bare) && bare.text === "undefined") return true;
  return ts.isArrayLiteralExpression(bare) && bare.elements.nodes.length === 0;
}

/** The signal names Node's table (and the runtime's twin) resolves —
 * killSignal literals are validated HERE so an unknown name is a
 * compile-time fence instead of Node's runtime ERR_UNKNOWN_SIGNAL. */
const NODE_SIGNAL_NAMES = new Set([
  "SIGHUP",
  "SIGINT",
  "SIGQUIT",
  "SIGILL",
  "SIGTRAP",
  "SIGABRT",
  "SIGIOT",
  "SIGBUS",
  "SIGFPE",
  "SIGKILL",
  "SIGUSR1",
  "SIGSEGV",
  "SIGUSR2",
  "SIGPIPE",
  "SIGALRM",
  "SIGTERM",
  "SIGCHLD",
  "SIGCONT",
  "SIGSTOP",
  "SIGTSTP",
  "SIGTTIN",
  "SIGTTOU",
  "SIGURG",
  "SIGXCPU",
  "SIGXFSZ",
  "SIGVTALRM",
  "SIGPROF",
  "SIGWINCH",
  "SIGSYS",
  "SIGIO",
  "SIGINFO",
]);

/** Node's convertToValidSignal uppercases a killSignal name before its
 * table lookup, so "sigkill" and "SigTerm" resolve like the uppercase
 * spelling; an unknown name stays a compile-time fence. */
function isNodeSignalName(value: string): boolean {
  return NODE_SIGNAL_NAMES.has(value.toUpperCase());
}

/** A run-time Buffer-encoding NAME — the value's type must be a union of
 * Buffer encoding string literals (`BufferEncoding` and its spellings), so
 * every run-time value is a name Node's tables accept, and the call
 * decodes through it. A widened `string`, a "buffer" or nullish arm, and
 * any other value make the capture's static type depend on the value, so
 * they fence. */
export function encodingNameValue(lowerer: Lowerer, what: string, node: ts.Expression): IrExpr {
  const t = lowerer.typeOf(node);
  const arms = t.flags & ts.TypeFlags.Union ? ts.constituentTypes(t) : [t];
  const fence = (): never =>
    lowerer.noLowering(
      `${what} with this encoding value`,
      node,
      'encoding is a Buffer encoding name literal, or a value typed as a union of them; "buffer"/null select the Buffer result',
    );
  if (arms.length === 0) fence();
  for (const arm of arms) {
    if (!arm.isStringLiteralType() || knownBufEncoding(arm.value) === undefined) fence();
  }
  const value = lowerer.lowerExpr(node);
  if (value.type.kind !== "string") fence();
  return value;
}

/** `spawnSync(command, args?, options?)` → one cp.spawnSync /
 * cp.spawnSyncOpts libCall. An omitted args list completes to an empty
 * string[] literal (Node's default). The options argument must be an
 * object LITERAL whose members are drawn from the honestly-implemented
 * set: `encoding` (the "utf8"/"utf-8" literal — the runtime captures
 * utf8 unconditionally, and the option flips @types/node's
 * stdout/stderr to string), `timeout` (ms — killSignal fires at the
 * deadline and the result carries error: ETIMEDOUT + the signal, never
 * a throw: Node's spawnSync shape), `killSignal` (a signal-name
 * literal, validated against Node's table), `stdio` (the "pipe"/
 * "ignore"/"inherit" string form or a 3-tuple of those — non-piped
 * outputs read "" where Node types them null, spawnSync's documented
 * stance), `env` (a REPLACEMENT environment), `cwd` (the child's
 * directory), `input` (the string piped to its stdin, `| undefined`
 * meaning absent), `shell` (a boolean literal: the complete command line
 * runs through /bin/sh -c, with an empty args list only — Node warns
 * DEP0190 for separate shell args), and
 * `windowsHide` (a POSIX no-op, evaluated for side effects). Everything
 * else (maxBuffer, ...) fences by name. A TYPED options value
 * (SpawnSyncOptionsWithStringEncoding) reads its members at the call.
 * The bare `{ encoding: "utf8" }` shape keeps its historical
 * cp.spawnSync lowering. */
export function lowerSpawnSyncCall(lowerer: Lowerer, expr: ts.CallExpression, loc: SrcLoc): IrExpr {
  if (expr.arguments.nodes.length > 3 || expr.arguments.nodes.some(ts.isSpreadElement)) {
    lowerer.noLowering(
      "spawnSync with this argument shape",
      expr,
      "the supported form is spawnSync(command, args?, options?)",
    );
  }
  const cmd = lowerer.lowerExprExpecting(expr.arguments.nodes[0]!, STRING);
  const argv = lowerChildArgsArg(lowerer, expr.arguments.nodes[1], loc);
  const optsNode = expr.arguments.nodes[2];

  let timeout: IrExpr = numLit(0, loc);
  let killSignal: IrExpr = { kind: "strLit", value: "", type: STRING, loc };
  // The encoding option's canonical Buffer encoding name ("" = the
  // unencoded Buffer form, Node's default): the STRING reads of the
  // capture decode the bytes through it.
  let encoding: IrExpr = { kind: "strLit", value: "", type: STRING, loc };
  // spawnSync's own maxBuffer: cp.maxBuffer validates it and arms it as the
  // next capture's limit (Node's 1 MiB without it).
  let maxBuffer: IrExpr | null = null;
  // stdio modes (scr_child.c's core): stdin 0 = /dev/null ("pipe" with
  // no input and "ignore" both read nothing), 1 = ignore, 2 = inherit;
  // stdout/stderr 0 = capture, 1 = ignore, 2 = inherit. A slot whose TYPE
  // is a union of the supported literals carries a runtime mode expression.
  let inMode: IrExpr = numLit(0, loc),
    outMode: IrExpr = numLit(0, loc),
    errMode: IrExpr = numLit(0, loc);
  // stdio[0] is a pipe only when the option never says otherwise: "ignore"
  // and "inherit" both take the child's fd 0 away, and Node drops `input`
  // there instead of piping it.
  let stdinPiped = true;
  // The stdin slot resolved at the call (a union-typed entry): whether it
  // honors `input` then rides on the runtime mode, where 0 is the pipe.
  let stdinModeRuntime = false;
  // A RUNTIME stdio string (the defaultRunner idiom: `options?.stdio ??
  // "pipe"`) — accepted when its TYPE proves every arm is a supported
  // literal; the runtime maps the value to the modes at the call.
  let stdioStr: IrExpr | null = null;
  // The `env` option's [k,v,...] pairs, which replace the child's environment.
  let envPairs: IrExpr | null = null;
  // `cwd` and `input` (the SCR_CHILD_CP_OPTIONS build). Presence rides
  // apart from the value: "" is an ABSENT cwd (the runtime's len-0 test
  // — a real empty cwd is invalid anyway) and undefined input means no
  // stdin pipe at all, where "" pipes one that ends immediately.
  const emptyStr: IrExpr = { kind: "strLit", value: "", type: STRING, loc };
  let cwd: IrExpr = emptyStr;
  let input: IrExpr = emptyStr;
  let hasInput: IrExpr = boolLit(false, loc);
  // Node's shell form: the command line runs through /bin/sh -c.
  let shell: IrExpr = boolLit(false, loc);
  let extOptions = false; // cwd, input, or shell present: the extended entry point
  let plain = true; // no behavior-changing option: the historical libCall
  // A union-typed or checked-dynamic `input` is read once into hidden
  // locals that its presence test and its value share, so a getter or a
  // call in the member runs exactly once, as the options object's
  // evaluation does. `inputStage` holds the member's statements (emitted
  // where it sits); `inputCheck` holds Node's stdio[0] refusal, raised
  // only after the launch's other checks.
  let inputStage: IrStmt[] | null = null;
  let inputCheck: IrStmt[] | null = null;
  // The options whose values reach the call, in source order: the
  // extended entry point's prelude evaluates them in this order, and the
  // other entry points pass it to withChildArgsCheck as the order of their
  // arguments. `stdio` stands for slots or a string that resolve at the
  // call; an `effect` is the value of a member decided by its type (a stdio,
  // encoding or killSignal literal) whose evaluation can be observed.
  const optionOrder: (
    | "timeout"
    | "cwd"
    | "stdio"
    | "input"
    | "windowsHide"
    | "encoding"
    | "maxBuffer"
    | { effect: IrExpr }
  )[] = [];
  let stdioRefusal: IrStmt[] | null = null;
  const evaluateFor = (node: ts.Expression): void => {
    for (const value of optionMemberEffects(lowerer, node)) {
      optionOrder.push({ effect: value });
      plain = false;
    }
  };
  // A `windowsHide` value whose evaluation can be observed (a call, a
  // getter): it runs where the member sits, through the extended entry
  // point's ordered prelude.
  const windowsHideValues: IrExpr[] = [];
  const launchChecks = (): IrStmt[] | undefined => {
    const checks = [...(stdioRefusal ?? []), ...(inputCheck ?? [])];
    return checks.length === 0 ? undefined : checks;
  };

  if (optsNode) {
    if (!ts.isObjectLiteralExpression(optsNode)) {
      // The options value is lowered once here, for both the record probe and
      // the checked-dynamic fallback below. Lowering it a second time through
      // lowerExprExpecting repeated every call and hidden local it holds, so
      // nested launches (a list built by calling spawnSync again, a computed
      // options value) multiplied their work at every link.
      const opts = lowerer.lowerExprBeforeSlotCoercion(optsNode, DYN);
      const runtime = lowerSpawnSyncRuntimeOptions(
        lowerer,
        opts,
        optsNode,
        expr.arguments.nodes[1],
        loc,
      );
      if (runtime) {
        const call = (
          fn: "cp.spawnSyncExt" | "cp.spawnSyncExtEnv",
          extra: IrExpr[],
          callCmd: IrExpr = cmd,
          callArgs: IrExpr = argv,
        ): IrExpr =>
          withChildArgsCheck(
            lowerer,
            {
              kind: "libCall",
              fn,
              args: [
                callCmd,
                callArgs,
                runtime.timeout,
                killSignal,
                runtime.inMode,
                runtime.outMode,
                runtime.errMode,
                runtime.cwd,
                runtime.input,
                runtime.hasInput,
                runtime.shell,
                ...extra,
                runtime.encoding,
              ],
              type: SPAWNRES_T,
              loc,
            },
            0,
            // The env pairs ride only when the entry point takes them; the
            // trailing argument is the encoding otherwise.
            (a) => ({ cwd: a[7], envPairs: extra.length > 0 ? a[11] : undefined }),
            loc,
          );
        // An absent `env` inherits our environment; a present one replaces
        // it. The two entry points differ only in that argument, so the
        // member's presence test picks one at the call. Node evaluates the
        // command and its arguments before it reads the options record, so
        // both go into hidden locals the presence test follows: a command
        // that adds or drops `env` in the record decides the entry point,
        // as it does under Node.
        if (runtime.hasEnv !== null && runtime.envPairs !== null) {
          const cmdLocal = lowerer.declareHiddenLocal("%spawnSyncCmd", cmd.type);
          const argvLocal = lowerer.declareHiddenLocal("%spawnSyncArgs", argv.type);
          const cmdArg = varRef(cmdLocal.id, cmd.type, loc);
          const argvArg = varRef(argvLocal.id, argv.type, loc);
          return {
            kind: "seqExpr",
            stmts: [
              { kind: "varDecl", localId: cmdLocal.id, init: cmd, loc },
              { kind: "varDecl", localId: argvLocal.id, init: argv, loc },
            ],
            result: {
              kind: "ternary",
              cond: runtime.hasEnv,
              then: call("cp.spawnSyncExtEnv", [runtime.envPairs], cmdArg, argvArg),
              else_: call("cp.spawnSyncExt", [], cmdArg, argvArg),
              type: SPAWNRES_T,
              loc,
            },
            type: SPAWNRES_T,
            loc,
          };
        }
        return call("cp.spawnSyncExt", []);
      }
      return {
        kind: "libCall",
        fn: "cp.spawnSyncDynamic",
        // The arguments and the options are the values lowered above: Node
        // evaluates both before it reads the options, and lowering either a
        // second time here duplicated the work of whatever they contain.
        args: [cmd, argv, lowerer.coerceExistingInto(optsNode, opts, DYN)],
        type: SPAWNRES_T,
        loc,
      };
    }
    const applyStdio = (node: ts.Expression): void => {
      const modeOf = (v: string, fd: 0 | 1 | 2): void => {
        if (v === "pipe") return; // the default modes
        if (fd === 0) stdinPiped = false;
        if (v === "ignore") {
          if (fd === 1) outMode = numLit(1, loc);
          if (fd === 2) errMode = numLit(1, loc);
          return;
        }
        if (v === "inherit") {
          if (fd === 0) inMode = numLit(2, loc);
          if (fd === 1) outMode = numLit(2, loc);
          if (fd === 2) errMode = numLit(2, loc);
          return;
        }
        lowerer.noLowering(
          `spawnSync with stdio "${v}"`,
          node,
          '"pipe", "ignore", and "inherit" are the supported stdio modes',
        );
      };
      const t = lowerer.typeOf(node);
      // A nullish scalar is Node's default: every slot piped.
      if (t.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)) {
        evaluateFor(node);
        return;
      }
      if (ts.isArrayLiteralExpression(node)) {
        const entries = stdioLiteralEntries(lowerer, node);
        const verdict =
          entries === null ? null : stdioArrayVerdict(entries, { sync: true, fork: false });
        if (entries !== null && verdict !== null) {
          const evaluated = stdioEntryEval(lowerer, entries, 0, loc);
          inMode = evaluated.mode;
          optionOrder.push("stdio");
          extOptions = true;
          stdioRefusal = [
            { kind: "exprStmt", expr: stdioRaise(verdict, evaluated.read, loc), loc },
          ];
          return;
        }
      }
      if (t.isStringLiteralType()) {
        modeOf(t.value, 0);
        modeOf(t.value, 1);
        modeOf(t.value, 2);
        evaluateFor(node);
        return;
      }
      if (ts.isArrayLiteralExpression(node) && node.elements.nodes.length === 3) {
        let slotRuntime = false;
        // The slots run left to right where the member sits: one decided
        // by its type is evaluated as a step of its own, and the runtime
        // slots are read together at the "stdio" step. A literal slot
        // after a runtime one therefore keeps its place only when it
        // cannot be observed.
        const effects: IrExpr[] = [];
        node.elements.nodes.forEach((el, i) => {
          const et = lowerer.typeOf(el);
          // null and undefined mean the default "pipe" entry.
          if (et.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)) {
            effects.push(...optionMemberEffects(lowerer, el));
            return;
          }
          if (!et.isStringLiteralType()) {
            // A slot typed as a union of the supported literals maps at
            // the call. stdin's "ignore" and "pipe" both read nothing, but
            // only "pipe" (mode 0) honors `input`, so the arms stay apart
            // here as they do in the typed-options helper.
            const chain = stdioModeChain(lowerer, el, { pipe: 0, ignore: 1, inherit: 2 });
            if (chain === null)
              lowerer.noLowering("spawnSync stdio tuple entries beyond string literals", el);
            if (effects.length > 0) {
              lowerer.noLowering(
                "spawnSync with a runtime stdio slot after a slot that must be evaluated",
                el,
                "write the slots as literals, or bind the earlier slot's value to a constant before the call",
              );
            }
            if (i === 0) {
              inMode = chain;
              stdinModeRuntime = true;
            } else if (i === 1) outMode = chain;
            else errMode = chain;
            slotRuntime = true;
            return;
          }
          modeOf(et.value, i as 0 | 1 | 2);
          effects.push(...optionMemberEffects(lowerer, el));
        });
        // A slot that resolves at the call is read where the member sits
        // among the other options, before the members written after it run.
        if (slotRuntime) optionOrder.push("stdio");
        for (const value of effects) optionOrder.push({ effect: value });
        if (effects.length > 0) plain = false;
        return;
      }
      // A runtime string whose TYPE pins every possible value to the
      // supported literals — the modes resolve at the call instead.
      const arms: readonly ts.Type[] = t.isUnionType() ? ts.constituentTypes(t) : [t];
      if (
        arms.length > 0 &&
        arms.every(
          (a) =>
            a.isStringLiteralType() &&
            (a.value === "pipe" || a.value === "ignore" || a.value === "inherit"),
        )
      ) {
        stdioStr = lowerer.lowerExprExpecting(node, STRING);
        optionOrder.push("stdio");
        return;
      }
      lowerer.noLowering(
        "spawnSync with this stdio option",
        node,
        'stdio takes a "pipe"/"ignore"/"inherit" literal (or a value typed as a union of those), or a 3-tuple of literals',
      );
    };
    for (const p of optsNode.properties.nodes) {
      const m = optionMember(p);
      if (!m) {
        lowerer.noLowering(
          "spawnSync with this options shape",
          p,
          "spreads and computed keys have no lowering — write each member inline",
        );
      }
      switch (m.name) {
        case "encoding": {
          // Node's normalizeSpawnArguments: null/undefined mean the Buffer
          // form; "buffer" is the same; otherwise the value must name a
          // Buffer encoding, which the result's STRING reads decode with.
          const t = lowerer.typeOf(m.value);
          if (t.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)) {
            // The Buffer form; the value still evaluates where it sits.
            encoding = strLit("", loc);
            evaluateFor(m.value);
            break;
          }
          if (t.isStringLiteralType()) {
            if (t.value === "buffer") {
              // Node's normalizing of "buffer".
              encoding = strLit("", loc);
              evaluateFor(m.value);
              break;
            }
            const lit = knownBufEncoding(t.value);
            if (lit === undefined) {
              lowerer.noLowering(
                `spawnSync with encoding "${t.value}"`,
                m.value,
                'a Buffer encoding name (or "buffer"/null for the Buffer form) is the supported encoding option',
              );
            }
            encoding = strLit(lit, loc);
            evaluateFor(m.value);
          } else {
            // A value whose TYPE is a Buffer encoding name (BufferEncoding
            // and its spellings): the runtime decodes per read with the
            // name it holds. A nullish or "buffer" arm would make the
            // capture's type depend on the value, which fences.
            encoding = encodingNameValue(lowerer, "spawnSync", m.value);
          }
          optionOrder.push("encoding");
          plain = false;
          break;
        }
        case "maxBuffer":
          maxBuffer = lowerer.lowerExprExpecting(m.value, F64);
          optionOrder.push("maxBuffer");
          plain = false;
          break;
        case "timeout":
          timeout = lowerer.lowerExprExpecting(m.value, F64);
          optionOrder.push("timeout");
          plain = false;
          break;
        case "killSignal": {
          const t = lowerer.typeOf(m.value);
          if (!t.isStringLiteralType() || !isNodeSignalName(t.value)) {
            lowerer.noLowering(
              "spawnSync with this killSignal",
              m.value,
              'a signal-name literal from Node\'s table ("SIGTERM", "SIGKILL", ...) is the supported form',
            );
          }
          killSignal = { kind: "strLit", value: t.value, type: STRING, loc };
          plain = false;
          evaluateFor(m.value);
          break;
        }
        case "stdio":
          applyStdio(m.value);
          plain = false;
          break;
        case "windowsHide":
          // Node reads it on Windows only; the value is still evaluated
          // where the member sits.
          windowsOnlyOption(lowerer, "spawnSync", m.name, p, m.value, (value) => {
            windowsHideValues.push(value);
            optionOrder.push("windowsHide");
            extOptions = true;
            plain = false;
          });
          break;
        case "env": {
          // A REPLACEMENT environment, as for spawn and execFileSync, whose
          // value may be absent at run time (an optional environment). This
          // entry point takes the pairs ALONE — the runtime reads NULL as
          // the inherited environment, which the frontend cannot spell — so
          // the absent arm passes this process's own pairs, the environment
          // Node's inherit hands the child.
          //
          // The value is held where the member sits; whether it replaces
          // or inherits, and the pairs themselves, are read once every
          // other option has run, as Node enumerates the environment only
          // after it has the whole options object (a later member that
          // sets a variable of this process reaches an inherited one).
          const envOption = lowerOptionalEnvOption(lowerer, m.value, loc, true);
          if (envOption === null) {
            lowerer.noLowering(
              "spawnSync with this env option",
              m.value,
              "pass a string-keyed object (spread process.env or build a Record<string, string>), or an optional parameter of one",
            );
          }
          const pairs = envOption.envPairs;
          const inherited: IrExpr = {
            kind: "libCall",
            fn: "process.envPairs",
            args: [],
            type: arrayOf(STRING),
            loc,
          };
          const presence = envOption.hasEnv;
          if (presence.kind === "boolLit") {
            envPairs = presence.value ? pairs : inherited;
          } else if (presence.kind === "seqExpr" && presence.result.kind === "boolLit") {
            // The presence is known; the statements hold the value or run
            // an absent value's effects.
            optionOrder.push({ effect: presence });
            envPairs = presence.result.value ? pairs : inherited;
          } else {
            const present = lowerer.declareHiddenLocal("%spawnSyncHasEnv", BOOL);
            optionOrder.push({
              effect: {
                kind: "seqExpr",
                stmts: [{ kind: "varDecl", localId: present.id, init: presence, loc }],
                result: numLit(0, loc),
                type: F64,
                loc,
              },
            });
            envPairs = {
              kind: "ternary",
              cond: varRef(present.id, BOOL, loc),
              then: pairs,
              else_: inherited,
              type: arrayOf(STRING),
              loc,
            };
          }
          plain = false;
          break;
        }
        case "cwd":
          cwd = lowerer.lowerExprExpecting(m.value, STRING);
          optionOrder.push("cwd");
          extOptions = true;
          plain = false;
          break;
        case "shell":
          if (m.value.kind === ts.SyntaxKind.TrueKeyword) {
            // Node joins [command, ...args] with single spaces and warns
            // DEP0190 for a non-empty list: the runtime does both.
            shell = boolLit(true, loc);
            extOptions = true;
            plain = false;
          } else if (m.value.kind === ts.SyntaxKind.FalseKeyword) {
            shell = boolLit(false, loc); // Node's default
          } else {
            lowerer.noLowering(
              "spawnSync with a non-literal shell option",
              m.value,
              "shell must be a boolean literal",
            );
          }
          break;
        case "input": {
          // string | undefined, Node's exact member semantics (see
          // execFileSync): the undefined arm is an ABSENT option. The
          // presence test and the value share ONE read (the hidden local
          // below), so any expression qualifies and a getter or call in it
          // runs exactly once, as the options object's evaluation does.
          if (lowerer.typeOf(m.value).flags & ts.TypeFlags.Undefined) break;
          const it = lowerer.mapTypeOf(lowerer.typeOf(m.value));
          const uTag = it?.kind === "union" ? lowerer.armTag(it.unionId, UNDEFINED_T) : -1;
          const sTag = it?.kind === "union" ? lowerer.armTag(it.unionId, STRING) : -1;
          if (it?.kind === "union" && uTag >= 0 && sTag >= 0) {
            const readValue = lowerer.lowerExpr(m.value);
            const slot = lowerer.declareHiddenLocal("%spawnSyncInput", readValue.type);
            inputStage = [{ kind: "varDecl", localId: slot.id, init: readValue, loc }];
            const read: IrExpr = varRef(slot.id, readValue.type, loc);
            hasInput = {
              kind: "unionIsTag",
              unionId: it.unionId,
              tag: uTag,
              negated: true,
              value: read,
              type: BOOL,
              loc,
            };
            input = {
              kind: "ternary",
              cond: {
                kind: "unionIsTag",
                unionId: it.unionId,
                tag: uTag,
                negated: false,
                value: read,
                type: BOOL,
                loc,
              },
              then: emptyStr,
              else_: {
                kind: "unionNarrow",
                unionId: it.unionId,
                tag: sTag,
                value: read,
                type: STRING,
                loc,
              },
              type: STRING,
              loc,
            };
            optionOrder.push("input");
            extOptions = true;
            plain = false;
            break;
          }
          // The LOWERED value decides a checked-dynamic member: `any` has
          // no mapped type of its own, and an assertion keeps the value's
          // own kind. Node's stdio[0] rule applies there (see
          // lowerDynamicInput), with the type refusal raised only after the
          // launch's other checks.
          const read = lowerer.lowerExpr(m.value);
          if (read.type.kind === "dyn") {
            const dynamic = lowerDynamicInput(lowerer, m.value, read, loc);
            inputStage = dynamic.stmts;
            inputCheck = [dynamic.check];
            input = dynamic.input;
            hasInput = dynamic.hasInput;
            optionOrder.push("input");
            extOptions = true;
            plain = false;
            break;
          }
          if (isUnitType(read.type)) {
            // A null or undefined value is an ABSENT option; the expression
            // still evaluates for its side effects.
            if (read.kind !== "unitLit") inputStage = [{ kind: "exprStmt", expr: read, loc }];
            optionOrder.push("input");
            extOptions = true;
            plain = false;
            break;
          }
          input = lowerer.coerceInto(m.value, read, STRING);
          optionOrder.push("input");
          hasInput = boolLit(true, loc);
          extOptions = true;
          plain = false;
          break;
        }
        default:
          lowerer.noLowering(
            `spawnSync option '${m.name}'`,
            p,
            "encoding, timeout, killSignal, stdio, env, cwd, input, shell, and windowsHide are the supported options",
          );
      }
    }
  }
  if (plain) {
    return withChildArgsCheck(
      lowerer,
      { kind: "libCall", fn: "cp.spawnSync", args: [cmd, argv, encoding], type: SPAWNRES_T, loc },
      0,
      () => ({}),
      loc,
    );
  }
  // The order of the non-extended entry points' arguments: the command, the
  // arguments, then each option where it is written (the extended entry
  // point binds them in its own prelude below), and the environment last,
  // once every option has run. `at` names the launch arguments an option
  // becomes.
  const sourceOrderOf = (
    at: Partial<Record<"timeout" | "stdio" | "encoding", number[]>>,
    envAt?: number,
  ): ChildEvalStep[] => [
    0,
    1,
    ...optionOrder.flatMap((option): ChildEvalStep[] =>
      typeof option === "object"
        ? [option]
        : option === "maxBuffer"
          ? ["limit"]
          : option === "timeout" || option === "stdio" || option === "encoding"
            ? (at[option] ?? [])
            : [],
    ),
    ...(envAt === undefined ? [] : [envAt]),
  ];
  if (stdioStr !== null && envPairs !== null) {
    lowerer.noLowering(
      "spawnSync with a runtime stdio value and env",
      optsNode!,
      'pass stdio as a "pipe"/"ignore"/"inherit" literal when env is set',
    );
  }
  if (stdioStr !== null) {
    if (windowsHideValues.length > 0) {
      lowerer.noLowering(
        "spawnSync with a runtime stdio value and a windowsHide value that must be evaluated",
        optsNode!,
        'pass stdio as a "pipe"/"ignore"/"inherit" literal, or bind the windowsHide value to a constant before the call',
      );
    }
    if (extOptions) {
      lowerer.noLowering(
        "spawnSync with a runtime stdio value and cwd, input, or shell",
        optsNode!,
        'pass stdio as a "pipe"/"ignore"/"inherit" literal when cwd, input, or shell is set',
      );
    }
    return withChildArgsCheck(
      lowerer,
      {
        kind: "libCall",
        fn: "cp.spawnSyncStdioStr",
        args: [cmd, argv, timeout, killSignal, stdioStr, encoding],
        type: SPAWNRES_T,
        loc,
      },
      0,
      () => ({ maxBuffer: armedMaxBuffer(maxBuffer, true) }),
      loc,
      sourceOrderOf({ timeout: [2], stdio: [4], encoding: [5] }),
    );
  }
  if (extOptions) {
    // Node ignores `input` when stdio[0] takes the child's fd 0 away
    // ("ignore" is /dev/null, "inherit" the parent's): the option is dead
    // there, not a pipe. Its expression still runs — Node evaluates the
    // member before the call — so it stays an argument, and `has_input`
    // false keeps it out of the child's stdin. A union-typed stdin slot
    // decides that at the call instead: mode 0 is the only stdin mode that
    // honors `input` (the test the typed-options helper makes).
    const ignoreInput = !stdinPiped;
    // The call's prelude evaluates the command, the arguments and the
    // options in source order, each into a hidden local the call reads, so
    // an earlier option that changes a later one's value (a getter, a call)
    // is seen as in Node. A union `input` lands in the hidden local its tag
    // test and its value share, and a union stdio slot is read where its
    // member sits, so a side effect in a later member (the `input`
    // expression, say) cannot change the mode the call already chose.
    // Literals need no local.
    const prelude: IrStmt[] = [];
    const bind = (name: string, value: IrExpr): IrExpr => {
      if (value.kind === "strLit" || value.kind === "numLit" || value.kind === "boolLit")
        return value;
      const local = lowerer.declareHiddenLocal(name, value.type);
      prelude.push({ kind: "varDecl", localId: local.id, init: value, loc });
      return varRef(local.id, value.type, loc);
    };
    const cmdArg = bind("%spawnSyncCmd", cmd);
    const argvArg = bind("%spawnSyncArgs", argv);
    let timeoutArg = timeout;
    let cwdArg = cwd;
    let inputArg = input;
    // The environment is read after every option (see the env member).
    const envArg = envPairs;
    let stdinModeArg = inMode;
    let outModeArg = outMode;
    let errModeArg = errMode;
    let encodingArg = encoding;
    let maxBufferArg = maxBuffer;
    for (const option of optionOrder) {
      if (option === "timeout") timeoutArg = bind("%spawnSyncTimeout", timeout);
      else if (option === "cwd") cwdArg = bind("%spawnSyncCwd", cwd);
      else if (option === "stdio") {
        // Each slot runs once, left to right as the array literal does.
        stdinModeArg = bind("%spawnSyncStdinMode", inMode);
        outModeArg = bind("%spawnSyncStdoutMode", outMode);
        errModeArg = bind("%spawnSyncStderrMode", errMode);
      } else if (option === "input") {
        if (inputStage !== null) prelude.push(...inputStage);
        else inputArg = bind("%spawnSyncInput", input);
      } else if (option === "windowsHide") {
        const value = windowsHideValues.shift();
        if (value !== undefined) bind("%spawnSyncWindowsHide", value);
      } else if (option === "encoding") {
        encodingArg = bind("%spawnSyncEncoding", encoding);
      } else if (option === "maxBuffer" && maxBuffer !== null) {
        maxBufferArg = bind("%spawnSyncMaxBuffer", maxBuffer);
      } else if (typeof option === "object") {
        prelude.push({ kind: "exprStmt", expr: option.effect, loc });
      }
    }
    // An `input` option makes the call read the stdin slot's runtime mode
    // twice: once as the mode argument, once in the `has_input` test. The
    // slot's expression can have side effects (a getter, a call), and two
    // reads can answer differently — a second "ignore" would drop the input
    // the first "pipe" asked to pipe. Both uses read the local bound at the
    // stdio member. With no `input`, the false `has_input` short-circuits
    // the test.
    const hasInputArg: IrExpr = stdinModeRuntime
      ? {
          kind: "logical",
          op: "&&",
          left: hasInput,
          right: {
            kind: "bin",
            op: "===",
            left: stdinModeArg,
            right: numLit(0, loc),
            type: BOOL,
            loc,
          },
          type: BOOL,
          loc,
        }
      : ignoreInput
        ? boolLit(false, loc)
        : hasInput;
    const call = withChildArgsCheck(
      lowerer,
      {
        kind: "libCall",
        fn: envPairs !== null ? "cp.spawnSyncExtEnv" : "cp.spawnSyncExt",
        args: [
          cmdArg,
          argvArg,
          timeoutArg,
          killSignal,
          stdinModeArg,
          outModeArg,
          errModeArg,
          cwdArg,
          inputArg,
          hasInputArg,
          shell,
          ...(envArg !== null ? [envArg] : []),
          encodingArg,
        ],
        type: SPAWNRES_T,
        loc,
      },
      0,
      (a) => ({
        cwd: a[7],
        envPairs: envArg !== null ? a[11] : undefined,
        maxBuffer: armedMaxBuffer(maxBufferArg, true),
      }),
      loc,
      undefined,
      undefined,
      undefined,
      launchChecks(),
    );
    return prelude.length === 0
      ? call
      : { kind: "seqExpr", stmts: prelude, result: call, type: SPAWNRES_T, loc };
  }
  return withChildArgsCheck(
    lowerer,
    {
      kind: "libCall",
      fn: envPairs !== null ? "cp.spawnSyncEnv" : "cp.spawnSyncOpts",
      args: [
        cmd,
        argv,
        timeout,
        killSignal,
        inMode,
        outMode,
        errMode,
        ...(envPairs !== null ? [envPairs] : []),
        encoding,
      ],
      type: SPAWNRES_T,
      loc,
    },
    0,
    (a) => ({
      envPairs: envPairs !== null ? a[7] : undefined,
      maxBuffer: armedMaxBuffer(maxBuffer, true),
    }),
    loc,
    sourceOrderOf(
      { timeout: [2], stdio: [4, 5, 6], encoding: [envPairs !== null ? 8 : 7] },
      envPairs !== null ? 7 : undefined,
    ),
    undefined,
    undefined,
    launchChecks(),
  );
}

/** The RUNTIME half of the spawnSync options story: a non-literal
 * options argument whose type mapped to the interned spawnSync options
 * record (SpawnSyncOptionsWithStringEncoding). cwd/input/timeout/shell
 * read their fields with the literal path's defaults on the undefined
 * arm; the stdio modes compute through an interned helper over the
 * record, and a runtime mode outside "pipe"/"ignore"/"inherit" throws
 * the catchable TypeError the literal path fences at compile time. The
 * options expression re-reads per member, so only side-effect-free reads
 * qualify (the exec-options reader's discipline). `opts` is the caller's
 * single lowering of `optsNode`, which the checked-dynamic fallback uses
 * too: this probe answers null for every other shape, and lowering the
 * expression here as well would repeat it at every nested call. Null when
 * the shape isn't the spawnSync options record (the caller keeps its
 * fence). */
function lowerSpawnSyncRuntimeOptions(
  lowerer: Lowerer,
  opts: IrExpr,
  optsNode: ts.Expression,
  argsNode: ts.Expression | undefined,
  loc: SrcLoc,
): {
  cwd: IrExpr;
  input: IrExpr;
  hasInput: IrExpr;
  timeout: IrExpr;
  shell: IrExpr;
  inMode: IrExpr;
  outMode: IrExpr;
  errMode: IrExpr;
  /** The encoding option's name (the record requires it): the STRING
   * reads of the capture decode through it. */
  encoding: IrExpr;
  /** The `env` member's presence test, null when the record has no such
   * member; the pairs ride only the present branch. */
  hasEnv: IrExpr | null;
  envPairs: IrExpr | null;
} | null {
  if (opts.type.kind !== "record") return null;
  const shapeId = opts.type.shapeId;
  const shape = lowerer.shapes.get(shapeId);
  const names = shape?.fields.map((f) => f.name).join(",");
  if (names !== "cwd,encoding,env,input,shell,stdio,timeout,windowsHide") return null;
  if (opts.kind !== "varRef" && opts.kind !== "recordGet" && opts.kind !== "fieldGet") {
    lowerer.noLowering(
      "spawnSync with a computed options argument",
      optsNode,
      "the member reads re-read the options — bind the object to a const first",
    );
  }
  // The record carries `shell`, so the call MAY enable the shell at run
  // time. Node joins a non-empty args list unescaped and warns DEP0190
  // there; only an empty list provably never triggers that warning, so the
  // value form accepts the command-line idiom and refuses separate args.
  if (!staticallyEmptyArgs(argsNode)) {
    lowerer.noLowering(
      "spawnSync with a typed options value and separate arguments",
      argsNode!,
      "the options record may enable shell, where Node warns DEP0190 for unescaped arguments — put the complete command in the first argument and pass no args",
    );
  }
  const fieldType = (name: string): IrType => shape!.fields.find((f) => f.name === name)!.type;
  // field ?? default — the undefined arm takes the literal path's default.
  const readOpt = (name: string, dflt: IrExpr, armT: IrType): IrExpr => {
    const ft = fieldType(name);
    if (ft.kind !== "union")
      return { kind: "recordGet", obj: opts, shapeId, field: name, type: ft, loc };
    const uTag = lowerer.armTag(ft.unionId, UNDEFINED_T);
    const vTag = lowerer.armTag(ft.unionId, armT);
    const read: IrExpr = { kind: "recordGet", obj: opts, shapeId, field: name, type: ft, loc };
    return {
      kind: "ternary",
      cond: {
        kind: "unionIsTag",
        unionId: ft.unionId,
        tag: uTag,
        negated: false,
        value: read,
        type: BOOL,
        loc,
      },
      then: dflt,
      else_: { kind: "unionNarrow", unionId: ft.unionId, tag: vTag, value: read, type: armT, loc },
      type: armT,
      loc,
    };
  };
  const emptyStr: IrExpr = strLit("", loc);
  const modeCall = (fd: 0 | 1 | 2): IrExpr => ({
    kind: "call",
    callee: spawnSyncStdioModeHelper(lowerer, shapeId, fieldType("stdio"), fd, loc),
    args: [opts],
    type: F64,
    loc,
  });
  const inMode = modeCall(0);
  const encodingRead: IrExpr = {
    kind: "recordGet",
    obj: opts,
    shapeId,
    field: "encoding",
    type: STRING,
    loc,
  };
  // input's PRESENCE rides separately (undefined = the option is absent —
  // no stdin pipe; "" pipes empty stdin), and Node IGNORES it when
  // stdio[0] takes the child's fd 0 away ("ignore"/"inherit"): the option
  // is dead there, not a pipe. Mode 0 is the only stdin mode that honors
  // it.
  const inputT = fieldType("input");
  const hasInputField: IrExpr =
    inputT.kind === "union"
      ? {
          kind: "unionIsTag",
          unionId: inputT.unionId,
          tag: lowerer.armTag(inputT.unionId, UNDEFINED_T),
          negated: true,
          value: { kind: "recordGet", obj: opts, shapeId, field: "input", type: inputT, loc },
          type: BOOL,
          loc,
        }
      : boolLit(true, loc);
  // The `env` member replaces the child's environment. Presence rides
  // apart from the value (an absent option inherits ours): only the
  // present branch converts the record to pairs.
  const envField = shape!.fields.find((f) => f.name === "env");
  let hasEnv: IrExpr | null = null;
  let envPairs: IrExpr | null = null;
  if (envField) {
    const ft = envField.type;
    const readEnv: IrExpr = { kind: "recordGet", obj: opts, shapeId, field: "env", type: ft, loc };
    const pairsOf = (rec: IrType, value: IrExpr): IrExpr | null => {
      if (rec.kind !== "record") return null;
      const helper = lowerer.envToPairsHelper(rec.shapeId, loc);
      return helper === null
        ? null
        : { kind: "call", callee: helper, args: [value], type: arrayOf(STRING), loc };
    };
    if (ft.kind === "union") {
      const arms = lowerer.unions.get(ft.unionId)?.arms ?? [];
      let rec: IrType | null = null;
      for (const arm of arms) {
        if (arm.kind === "record") {
          rec = arm;
          break;
        }
      }
      const uTag = lowerer.armTag(ft.unionId, UNDEFINED_T);
      if (rec !== null && uTag >= 0) {
        hasEnv = {
          kind: "unionIsTag",
          unionId: ft.unionId,
          tag: uTag,
          negated: true,
          value: readEnv,
          type: BOOL,
          loc,
        };
        envPairs = pairsOf(rec, {
          kind: "unionNarrow",
          unionId: ft.unionId,
          tag: lowerer.armTag(ft.unionId, rec),
          value: readEnv,
          type: rec,
          loc,
        });
      }
    } else if (ft.kind === "record") {
      hasEnv = boolLit(true, loc);
      envPairs = pairsOf(ft, readEnv);
    }
    // A member that exists but cannot convert must not fall back to the
    // inheriting entry point: that would silently run the child WITHOUT
    // the environment the caller asked for.
    if (hasEnv === null || envPairs === null) {
      lowerer.noLowering(
        "spawnSync with an unsupported `env` record",
        optsNode,
        "every env value must be a string or `string | undefined` — the replacement environment converts to [key, value] pairs",
      );
    }
  }
  return {
    cwd: readOpt("cwd", emptyStr, STRING),
    input: readOpt("input", emptyStr, STRING),
    hasInput: {
      kind: "logical",
      op: "&&",
      left: hasInputField,
      right: {
        kind: "bin",
        op: "===",
        left: inMode,
        right: numLit(0, loc),
        type: BOOL,
        loc,
      },
      type: BOOL,
      loc,
    },
    timeout: readOpt("timeout", numLit(0, loc), F64),
    shell: readOpt("shell", boolLit(false, loc), BOOL),
    inMode,
    outMode: modeCall(1),
    errMode: modeCall(2),
    encoding: encodingRead,
    hasEnv,
    envPairs,
  };
}

/** Interned `%cp.spawnSyncStdioMode.<fd>` — the runtime stdio-mode
 * computation over the spawnSync options record: undefined stdio keeps
 * the default (every fd piped/captured), a single "pipe"/"ignore"/
 * "inherit" string applies to all three fds, an array reads its fd's
 * entry ("pipe" when the array is short — Node's default per fd). Any
 * other runtime string throws the catchable TypeError the literal path
 * fences at compile time. Mode 0 = pipe (capture for fds 1/2, /dev/null
 * that still honors `input` for fd 0), 1 = ignore, 2 = inherit. */
function spawnSyncStdioModeHelper(
  lowerer: Lowerer,
  shapeId: string,
  stdioT: IrType,
  fd: 0 | 1 | 2,
  loc: SrcLoc,
): string {
  const key = `cp.spawnsyncstdiomode:${shapeId}:${fd}`;
  const existing = lowerer.arrHofHelpers.get(key);
  if (existing) return existing;
  const name = keyedHelperName(lowerer, `%cp.spawnSyncStdioMode.${fd}`, key);
  lowerer.arrHofHelpers.set(key, name);
  const optsT: IrType = { kind: "record", shapeId };
  const strEq = (l: IrExpr, r: string): IrExpr => ({
    kind: "strEq",
    negated: false,
    left: l,
    right: strLit(r, loc),
    type: BOOL,
    loc,
  });
  const throwType = (msg: IrExpr): IrStmt => ({
    kind: "throw",
    value: {
      kind: "libCall",
      fn: "error.new",
      args: [msg],
      type: { kind: "object", className: "%TypeError" },
      loc,
    },
    loc,
  });
  const concat = (l: IrExpr, r: IrExpr): IrExpr => ({
    kind: "strConcat",
    left: l,
    right: r,
    type: STRING,
    loc,
  });
  const o = varRef("o.0", optsT, loc);
  const locals = [
    { id: "o.0", name: "o", type: optsT, mutable: false },
    { id: "s.0", name: "s", type: STRING, mutable: false },
    { id: "a.0", name: "a", type: arrayOf(STRING), mutable: false },
  ];
  const modeStmts = (s: IrExpr): IrStmt[] => [
    {
      kind: "if",
      cond: strEq(s, "pipe"),
      then: [{ kind: "return", value: numLit(0, loc), loc }],
      else_: null,
      loc,
    },
    {
      kind: "if",
      cond: strEq(s, "ignore"),
      then: [{ kind: "return", value: numLit(1, loc), loc }],
      else_: null,
      loc,
    },
    {
      kind: "if",
      cond: strEq(s, "inherit"),
      then: [{ kind: "return", value: numLit(2, loc), loc }],
      else_: null,
      loc,
    },
    throwType(
      concat(
        concat(strLit('spawnSync stdio "', loc), s),
        strLit(
          '" has no static lowering ("pipe", "ignore", and "inherit" are the supported modes)',
          loc,
        ),
      ),
    ),
  ];
  if (stdioT.kind !== "union")
    throw new InternalCompilerError("emitter bug: spawnSync stdio is not a union");
  const uTag = lowerer.armTag(stdioT.unionId, UNDEFINED_T);
  const sTag = lowerer.armTag(stdioT.unionId, STRING);
  const aTag = lowerer.armTag(stdioT.unionId, arrayOf(STRING));
  const sd: IrExpr = { kind: "recordGet", obj: o, shapeId, field: "stdio", type: stdioT, loc };
  const body: IrStmt[] = [
    {
      kind: "if",
      cond: {
        kind: "unionIsTag",
        unionId: stdioT.unionId,
        tag: uTag,
        negated: false,
        value: sd,
        type: BOOL,
        loc,
      },
      then: [{ kind: "return", value: numLit(0, loc), loc }],
      else_: null,
      loc,
    },
    {
      kind: "if",
      cond: {
        kind: "unionIsTag",
        unionId: stdioT.unionId,
        tag: sTag,
        negated: false,
        value: sd,
        type: BOOL,
        loc,
      },
      then: [
        {
          kind: "varDecl",
          localId: "s.0",
          init: {
            kind: "unionNarrow",
            unionId: stdioT.unionId,
            tag: sTag,
            value: sd,
            type: STRING,
            loc,
          },
          loc,
        },
        ...modeStmts(varRef("s.0", STRING, loc)),
      ],
      else_: null,
      loc,
    },
    {
      kind: "varDecl",
      localId: "a.0",
      init: {
        kind: "unionNarrow",
        unionId: stdioT.unionId,
        tag: aTag,
        value: sd,
        type: arrayOf(STRING),
        loc,
      },
      loc,
    },
  ];
  const aRef = varRef("a.0", arrayOf(STRING), loc);
  const lenGt: IrExpr = {
    kind: "bin",
    op: "<",
    left: numLit(fd, loc),
    right: { kind: "arrIntrinsic", method: "length", receiver: aRef, args: [], type: F64, loc },
    type: BOOL,
    loc,
  };
  body.push({
    kind: "if",
    cond: { kind: "unary", op: "!", operand: lenGt, type: BOOL, loc },
    then: [{ kind: "return", value: numLit(0, loc), loc }],
    else_: null,
    loc,
  });
  body.push(
    ...modeStmts({ kind: "arrayGet", arr: aRef, index: numLit(fd, loc), type: STRING, loc }),
  );
  lowerer.liftedFns.push({
    name,
    params: [{ localId: "o.0", name: "o", type: optsT }],
    returnType: F64,
    locals,
    body,
    loc,
  });
  return name;
}

/** A runtime stdio SLOT expression whose TYPE is a union of the supported
 * literals (`useStdin ? "pipe" : "ignore"`): the expression evaluates once
 * into a hidden local, and a strEq chain maps the value to its mode (0
 * ignore, 1 inherit, 3 pipe). The type proves the value is one of them; a
 * lying assertion lands on `invalid`, the error Node raises for the value it
 * reads. Null for anything else — the literal and fd paths, and the fences,
 * stay where they are. */
function stdioModeExpr(
  lowerer: Lowerer,
  el: ts.Expression,
  t: ts.Type,
  which: 0 | 1 | 2,
  invalid: (value: IrExpr) => IrExpr,
): IrExpr | null {
  const parts = t.isUnionType() ? ts.constituentTypes(t) : [t];
  if (parts.length < 2) return null;
  let hasPipe = false;
  let hasInherit = false;
  let hasIgnore = false;
  for (const part of parts) {
    if (!part.isStringLiteralType()) return null;
    const literal = part.value;
    if (literal === "pipe") hasPipe = true;
    else if (literal === "inherit") hasInherit = true;
    else if (literal === "ignore") hasIgnore = true;
    else return null;
  }
  const slotLoc = locOf(el);
  const value = lowerer.lowerExprExpecting(el, STRING);
  const local = lowerer.declareHiddenLocal(`stdio${which}`, STRING);
  local.mutable = true;
  const read = (): IrExpr => varRef(local.id, STRING, slotLoc);
  const withMode = (name: string, m: number, next: IrExpr): IrExpr => ({
    kind: "ternary",
    cond: {
      kind: "strEq",
      negated: false,
      left: read(),
      right: strLit(name, slotLoc),
      type: BOOL,
      loc: slotLoc,
    },
    then: numLit(m, slotLoc),
    else_: next,
    type: F64,
    loc: slotLoc,
  });
  let mode: IrExpr = invalid(read());
  if (hasPipe) mode = withMode("pipe", 3, mode);
  if (hasInherit) mode = withMode("inherit", 1, mode);
  if (hasIgnore) mode = withMode("ignore", 0, mode);
  return {
    kind: "seqExpr",
    stmts: [{ kind: "assign", localId: local.id, value, loc: slotLoc }],
    result: mode,
    type: F64,
    loc: slotLoc,
  };
}

/** `child[Symbol.dispose]()`: Node's ChildProcess dispose, which sends
 * SIGTERM only while `killed` is false. The receiver must type as a child
 * handle; any other element-access call is not ours. */
export function lowerChildDisposeCall(lowerer: Lowerer, call: ts.CallExpression): IrExpr | null {
  const access = call.expression;
  if (!ts.isElementAccessExpression(access) || access.questionDotToken || call.questionDotToken) {
    return null;
  }
  let key = access.argumentExpression;
  while (ts.isParenthesizedExpression(key)) key = key.expression;
  if (
    !ts.isPropertyAccessExpression(key) ||
    lowerer.stdlibGlobalMember(key, "Symbol") !== "dispose"
  ) {
    return null;
  }
  if (lowerer.mapTypeOf(lowerer.typeOf(access.expression))?.kind !== "child") return null;
  if (call.arguments.nodes.length > 0) {
    lowerer.noLowering("child[Symbol.dispose] with arguments", call);
  }
  return {
    kind: "libCall",
    fn: "child.dispose",
    args: [lowerer.lowerExpr(access.expression)],
    type: VOID,
    loc: locOf(call),
  };
}

/** `spawn(command, args?, options)` → one cp.spawn / cp.spawnOpts
 * libCall. Computed options use native runtime normalization. Inline
 * stdio accepts "ignore", "inherit", or "pipe" as the scalar, or the
 * 3-tuple whose stdin pipe becomes child.stdin, stdout/stderr pipes
 * become child.stdout/child.stderr, and output slots may also be number
 * fds; a 3-tuple slot whose type is a union of those literals
 * (`useStdin ? "pipe" : "ignore"`) evaluates once and maps to its mode
 * at the call. Omitting stdio uses Node's default: all three piped. The
 * other lowered members: `detached` (a boolean literal, inline or carried
 * by the conditional spread `...(c ? { detached: true } : {})` in either
 * orientation — POSIX_SPAWN_SETSID, the child gets its own session and
 * process group like Node's), `env` (a REPLACEMENT environment, the
 * exec-core pairs machinery), `cwd`, and `windowsHide` (a POSIX no-op).
 * `timeout`, `killSignal` and `signal` ride cp.spawnArmed (the
 * SCR_CHILD_CP_OPTIONS build), which runs Node's launch checks before the
 * child starts. The bare `{ stdio: "ignore" }` shape keeps its historical
 * cp.spawn lowering. */
export function lowerSpawnCall(lowerer: Lowerer, expr: ts.CallExpression, loc: SrcLoc): IrExpr {
  if (expr.arguments.nodes.length > 3 || expr.arguments.nodes.some(ts.isSpreadElement)) {
    lowerer.noLowering(
      "spawn with this argument shape",
      expr,
      'the supported form is spawn(command, args?, { stdio: "pipe" | "ignore" | "inherit", detached?, env?, cwd? })',
    );
  }
  const cmd = lowerer.lowerExprExpecting(expr.arguments.nodes[0]!, STRING);
  let argsNode: ts.Expression | undefined;
  let optsNode: ts.Expression | undefined;
  if (expr.arguments.nodes.length === 3) {
    argsNode = expr.arguments.nodes[1];
    optsNode = expr.arguments.nodes[2];
  } else if (expr.arguments.nodes.length === 2) {
    const second = expr.arguments.nodes[1]!;
    const secondType = lowerer.typeOf(second);
    const mapped = lowerer.mapTypeOf(secondType);
    if (
      lowerer.checker.isArrayType(secondType) ||
      lowerer.checker.isTupleType(secondType) ||
      (mapped?.kind === "array" && mapped.elem.kind === "string")
    )
      argsNode = second;
    else optsNode = second;
  }
  if (optsNode !== undefined && !ts.isObjectLiteralExpression(optsNode)) {
    return {
      kind: "libCall",
      fn: "cp.spawnDynamic",
      args: [
        cmd,
        lowerChildArgsArg(lowerer, argsNode, loc),
        lowerer.lowerExprExpecting(optsNode, DYN),
      ],
      type: CHILD_T,
      loc,
    };
  }

  const emptyStr: IrExpr = { kind: "strLit", value: "", type: STRING, loc };
  // Per-slot stdio modes (scr_child.c: 0 ignore, 1 inherit, 2 fd, 3 pipe)
  // and the out/err fd expressions for mode 2 (the daemon-log idiom:
  // stdio: ["ignore", logFd, logFd]). A slot whose TYPE is a union of the
  // supported literals carries a runtime mode expression (stdioModeExpr in
  // spawn, stdioModeChain in spawnSync).
  let sawStdio = false;
  let stdioRefusal: IrStmt[] | null = null;
  // A slot may be a runtime expression (a union of the three literals), so
  // each mode is an IrExpr: a literal here, the mapped expression there.
  let inMode: IrExpr = numLit(0, loc);
  let outMode: IrExpr = numLit(0, loc);
  let errMode: IrExpr = numLit(0, loc);
  let outFd: IrExpr = numLit(0, loc);
  let errFd: IrExpr = numLit(0, loc);
  let detached: IrExpr = boolLit(false, loc);
  let shell: IrExpr = boolLit(false, loc);
  // Node's spawn-side options, which the SCR_CHILD_CP_OPTIONS build
  // implements: `timeout` (0 = none), `killSignal` and `signal`. Any of
  // them switches the launch to cp.spawnArmed.
  let armed = false;
  let timeoutMs: IrExpr = numLit(0, loc);
  let killSignalOpt: IrExpr = dynUndefinedExpr(loc);
  let signalOpt: IrExpr = dynUndefinedExpr(loc);
  let hasEnv: IrExpr = boolLit(false, loc);
  let envPairs: IrExpr = { kind: "arrayLit", elems: [], type: arrayOf(STRING), loc };
  let cwd: IrExpr = emptyStr;
  let plain = true; // exactly { stdio: "ignore" }: the historical libCall
  // Node evaluates the command, then the arguments, then the options
  // object's members in source order. A member value that needs a hidden
  // local is bound in that order, so a side effect in an earlier member (a
  // call, an assignment) shapes a later one as it does under Node.
  const valuePrelude: IrStmt[] = [];
  const bindInto = (stmts: IrStmt[], name: string, value: IrExpr): IrExpr => {
    if (value.kind === "strLit" || value.kind === "numLit" || value.kind === "boolLit")
      return value;
    const local = lowerer.declareHiddenLocal(name, value.type);
    stmts.push({ kind: "varDecl", localId: local.id, init: value, loc });
    return varRef(local.id, value.type, loc);
  };
  const bind = (name: string, value: IrExpr): IrExpr => bindInto(valuePrelude, name, value);
  // An explicitly absent checked-dynamic member stays the undefined
  // literal: the emitter reads it to leave the event-target unit out, and
  // the runtime reads it as Node's absent option.
  const bindDyn = (name: string, value: IrExpr): IrExpr =>
    isDynUndefined(value) ? value : bind(name, value);
  // A member value whose meaning comes from its type (a stdio literal or a
  // nullish slot) still runs where it sits when its evaluation can be
  // observed; the prelude keeps it in source order.
  const evaluateFor = (node: ts.Expression): void => {
    for (const value of optionMemberEffects(lowerer, node)) {
      valuePrelude.push({ kind: "exprStmt", expr: value, loc });
      plain = false;
    }
  };

  if (optsNode && ts.isObjectLiteralExpression(optsNode)) {
    for (const p of optsNode.properties.nodes) {
      // The conditional-spread idiom `...(isWindows ? {} : { detached:
      // true })` (either orientation): the one carried member supported
      // is `detached` with a boolean literal — the platform-conditional
      // setsid. The condition evaluates at runtime; the empty arm
      // contributes Node's default (false).
      if (ts.isSpreadAssignment(p)) {
        const cs = conditionalSpreadOf(p.expression);
        if (
          cs !== null &&
          cs !== "unsupported" &&
          cs.props.length === 1 &&
          cs.props[0]!.name.text === "detached" &&
          ts.isPropertyAssignment(cs.props[0]!)
        ) {
          const v = (cs.props[0] as ts.PropertyAssignment).initializer;
          const lit =
            v.kind === ts.SyntaxKind.TrueKeyword
              ? true
              : v.kind === ts.SyntaxKind.FalseKeyword
                ? false
                : null;
          if (lit !== null) {
            const cond = lowerer.lowerCondition(cs.cond);
            detached = bind("%spawnDetached", {
              kind: "ternary",
              cond,
              then: boolLit(cs.whenTrue ? lit : false, loc),
              else_: boolLit(cs.whenTrue ? false : lit, loc),
              type: BOOL,
              loc,
            });
            plain = false;
            continue;
          }
        }
        lowerer.noLowering(
          "spawn with this options spread",
          p,
          "the one supported spread is the conditional `...(c ? { detached: <literal> } : {})` (either orientation) — write other members inline",
        );
      }
      const m = optionMember(p);
      if (!m) {
        lowerer.noLowering(
          "spawn with this options shape",
          p,
          "spreads and computed keys have no lowering — write each member inline",
        );
      }
      switch (m.name) {
        case "stdio": {
          // The 3-tuple form: every slot accepts a literal, including
          // "pipe" (child.stdin/stdout/stderr); stdout/stderr also accept
          // a number-typed fd (an openSync result — dup2'd into the child).
          // A slot EXPRESSION whose type is a union of the three literals
          // (`useStdin ? "pipe" : "ignore"`) evaluates once into a hidden
          // local and maps to its mode at the call.
          const tuple = ts.isArrayLiteralExpression(m.value) ? m.value : null;
          const entries = tuple === null ? null : stdioLiteralEntries(lowerer, tuple);
          const verdict =
            entries === null ? null : stdioArrayVerdict(entries, { sync: false, fork: false });
          if (entries !== null && verdict !== null) {
            const evaluated = stdioEntryEval(lowerer, entries, 3, loc);
            inMode = bind("%spawnStdioEntries", evaluated.mode);
            stdioRefusal = [
              { kind: "exprStmt", expr: stdioRaise(verdict, evaluated.read, loc), loc },
            ];
            sawStdio = true;
            plain = false;
            break;
          }
          if (tuple !== null && tuple.elements.nodes.length === 3) {
            const slot = (el: ts.Expression, which: 0 | 1 | 2): void => {
              const t = lowerer.typeOf(el);
              // null and undefined mean Node's default "pipe" entry.
              if (t.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)) {
                if (which === 0) inMode = numLit(3, loc);
                else if (which === 1) outMode = numLit(3, loc);
                else errMode = numLit(3, loc);
                plain = false;
                evaluateFor(el);
                return;
              }
              if (t.isStringLiteralType()) {
                if (t.value !== "ignore" && t.value !== "inherit" && t.value !== "pipe") {
                  lowerer.noLowering(
                    `spawn with stdio "${t.value}"`,
                    el,
                    '"ignore", "inherit", "pipe", and number output fds are the supported stdio slots',
                  );
                }
                const mode = numLit(t.value === "inherit" ? 1 : t.value === "pipe" ? 3 : 0, loc);
                if (which === 0) inMode = mode;
                else if (which === 1) outMode = mode;
                else errMode = mode;
                if (t.value === "pipe") plain = false;
                evaluateFor(el);
                return;
              }
              const runtimeMode = stdioModeExpr(lowerer, el, t, which, (value) => ({
                kind: "libCall",
                fn: "cp.stdioInvalid",
                args: [value],
                type: F64,
                loc: locOf(el),
              }));
              if (runtimeMode) {
                const mode = bind(`%spawnStdio${which}Mode`, runtimeMode);
                if (which === 0) inMode = mode;
                else if (which === 1) outMode = mode;
                else errMode = mode;
                plain = false;
                return;
              }
              if (which === 0) {
                lowerer.noLowering(
                  "spawn with this stdin slot",
                  el,
                  'stdin takes "pipe", "ignore", or "inherit" (fd stdin has no lowering)',
                );
              }
              if (lowerer.mapTypeOf(t)?.kind !== "f64") {
                lowerer.noLowering(
                  "spawn with this stdio option",
                  el,
                  'each slot is "ignore", "inherit", or a number fd (an openSync result)',
                );
              }
              const fd = bind(
                which === 1 ? "%spawnStdoutFd" : "%spawnStderrFd",
                lowerer.lowerExprExpecting(el, F64),
              );
              if (which === 1) {
                outMode = numLit(2, loc);
                outFd = fd;
              } else {
                errMode = numLit(2, loc);
                errFd = fd;
              }
            };
            tuple.elements.nodes.forEach((el, i) => slot(el, i as 0 | 1 | 2));
            sawStdio = true;
            plain = false;
            break;
          }
          const t = lowerer.typeOf(m.value);
          // A nullish scalar is Node's default: all three slots piped.
          if (t.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)) {
            inMode = outMode = errMode = numLit(3, loc);
            sawStdio = true;
            plain = false;
            evaluateFor(m.value);
            break;
          }
          // A scalar union-typed stdio expression feeds all three modes: it
          // is read once into a hidden local, so a side effect in the
          // expression runs once and the three modes cannot disagree.
          const scalarMode = stdioModeExpr(lowerer, m.value, t, 0, () =>
            nodeThrowExpr(
              1,
              "ERR_INVALID_ARG_VALUE",
              'spawn stdio must be "pipe", "ignore", or "inherit"',
              F64,
              loc,
            ),
          );
          if (scalarMode !== null) {
            inMode = outMode = errMode = bind("%spawnStdioMode", scalarMode);
            sawStdio = true;
            plain = false;
            break;
          }
          const v = t.isStringLiteralType() ? t.value : null;
          if (v !== "pipe" && v !== "ignore" && v !== "inherit") {
            lowerer.noLowering(
              "spawn with this stdio option",
              m.value,
              '"pipe", "ignore", and "inherit" are the supported stdio literals ' +
                "(or a 3-tuple of those and number output fds)",
            );
          }
          const mode = numLit(v === "inherit" ? 1 : v === "pipe" ? 3 : 0, loc);
          inMode = outMode = errMode = mode;
          sawStdio = true;
          if (v !== "ignore") plain = false;
          evaluateFor(m.value);
          break;
        }
        case "detached": {
          if (m.value.kind === ts.SyntaxKind.TrueKeyword) {
            detached = boolLit(true, loc);
            plain = false;
          } else if (m.value.kind === ts.SyntaxKind.FalseKeyword) {
            detached = boolLit(false, loc);
          } else {
            // A runtime boolean — the portable daemon idiom `detached:
            // process.platform !== "win32"` — reaches the same
            // POSIX_SPAWN_SETSID flag through scr_spawn_opts's bool slot.
            detached = bind(
              "%spawnDetached",
              lowerBuiltinOptionalDefault(lowerer, m.value, BOOL, boolLit(false, loc)),
            );
            plain = false;
          }
          break;
        }
        case "env": {
          const envOption = lowerOptionalEnvOption(lowerer, m.value, loc);
          if (envOption === null) {
            lowerer.noLowering(
              "spawn with this env option",
              m.value,
              "pass a string-keyed object (spread process.env or build a Record<string, string>), or an optional parameter of one",
            );
          }
          hasEnv = bind("%spawnHasEnv", envOption.hasEnv);
          envPairs = bind("%spawnEnv", envOption.envPairs);
          plain = false;
          break;
        }
        case "cwd":
          cwd = bind(
            "%spawnCwd",
            lowerBuiltinOptionalDefault(lowerer, m.value, STRING, strLit("", loc)),
          );
          plain = false;
          break;
        case "windowsHide":
        case "windowsVerbatimArguments":
          // Node reads them on Windows only (no console window; no
          // argument quoting). The value is evaluated where the member sits.
          windowsOnlyOption(lowerer, "spawn", m.name, p, m.value, (value) => {
            bind(m.name === "windowsHide" ? "%spawnWindowsHide" : "%spawnVerbatimArguments", value);
            plain = false;
          });
          break;
        case "shell":
          if (m.value.kind === ts.SyntaxKind.TrueKeyword) {
            shell = boolLit(true, loc);
            plain = false;
          } else if (m.value.kind === ts.SyntaxKind.FalseKeyword) {
            shell = boolLit(false, loc);
          } else {
            lowerer.noLowering(
              "spawn with a non-literal shell option",
              m.value,
              "shell must be a boolean literal",
            );
          }
          break;
        case "timeout": {
          // Node's validateTimeout: a nullish timeout is absent, and the
          // timer arms only for a positive one, so an absent value and 0
          // behave alike. A value that may be undefined lowers as
          // `value ?? 0`, which keeps its runtime timeout and validation.
          armed = true;
          plain = false;
          const t = lowerer.typeOf(m.value);
          const nullish = ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void;
          if ((t.flags & nullish) !== 0 && (t.flags & ~nullish) === 0) break;
          const parts = t.isUnionType() ? ts.constituentTypes(t) : [t];
          const present = parts.filter((part) => (part.flags & nullish) === 0);
          if (
            present.length < parts.length &&
            present.length === 1 &&
            (present[0]!.flags & (ts.TypeFlags.Number | ts.TypeFlags.NumberLiteral)) !== 0
          ) {
            timeoutMs = bind("%spawnTimeout", {
              kind: "nullish",
              left: lowerer.lowerExpr(m.value),
              right: numLit(0, loc),
              type: F64,
              loc,
            });
            break;
          }
          timeoutMs = bind("%spawnTimeout", lowerer.lowerExprExpecting(m.value, F64));
          break;
        }
        case "killSignal":
          // sanitizeKillSignal: a signal name in any case, or a signal
          // number from the platform's table. The runtime resolves and
          // rejects the value (ERR_UNKNOWN_SIGNAL, or
          // ERR_INVALID_ARG_TYPE for a non-string/number) before the
          // child starts; undefined and null are absent.
          killSignalOpt = bindDyn("%spawnKillSignal", lowerer.lowerExprExpecting(m.value, DYN));
          armed = true;
          plain = false;
          break;
        case "signal":
          // validateAbortSignal: an AbortSignal (Node's
          // ERR_INVALID_ARG_TYPE for anything else, null included). The
          // runtime checks the checked-dynamic handle's tag and
          // subscribes to the abort.
          signalOpt = bindDyn("%spawnSignal", lowerer.lowerExprExpecting(m.value, DYN));
          armed = true;
          plain = false;
          break;
        default:
          lowerer.noLowering(
            `spawn option '${m.name}'`,
            p,
            "stdio, detached, env, cwd, timeout, killSignal, signal, windowsHide, windowsVerbatimArguments, and shell are the supported options",
          );
      }
    }
  }
  if (!sawStdio) {
    inMode = outMode = errMode = numLit(3, loc);
    plain = false;
  }
  const argv = lowerChildArgsArg(lowerer, argsNode, loc);
  if (plain) {
    return withChildArgsCheck(
      lowerer,
      { kind: "libCall", fn: "cp.spawn", args: [cmd, argv], type: CHILD_T, loc },
      0,
      () => ({}),
      loc,
    );
  }
  const callOf = (callCmd: IrExpr, callArgs: IrExpr): IrExpr =>
    withChildArgsCheck(
      lowerer,
      armed
        ? {
            kind: "libCall",
            fn: "cp.spawnArmed",
            args: [
              callCmd,
              callArgs,
              inMode,
              outMode,
              errMode,
              outFd,
              errFd,
              detached,
              shell,
              hasEnv,
              envPairs,
              cwd,
              timeoutMs,
              killSignalOpt,
              signalOpt,
            ],
            type: CHILD_T,
            loc,
          }
        : {
            kind: "libCall",
            fn: "cp.spawnOpts",
            args: [
              callCmd,
              callArgs,
              inMode,
              outMode,
              errMode,
              outFd,
              errFd,
              detached,
              shell,
              hasEnv,
              envPairs,
              cwd,
            ],
            type: CHILD_T,
            loc,
          },
      0,
      (a) => ({ envPairs: a[10], cwd: a[11] }),
      loc,
      undefined,
      undefined,
      undefined,
      stdioRefusal ?? undefined,
    );
  if (valuePrelude.length === 0) return callOf(cmd, argv);
  // The bound member values were collected in source order; the command and
  // the arguments precede them, so an earlier value that changes a later
  // one's input is seen as in Node.
  const stmts: IrStmt[] = [];
  const callCmd = bindInto(stmts, "%spawnCmd", cmd);
  const callArgs = bindInto(stmts, "%spawnArgs", argv);
  stmts.push(...valuePrelude);
  return { kind: "seqExpr", stmts, result: callOf(callCmd, callArgs), type: CHILD_T, loc };
}

/** `fork(staticModulePath, args?, options?)` embeds the selected program
 * module and re-executes the native artifact with one private target id.
 * Node's default JSON IPC channel is always present. */
export function lowerForkCall(lowerer: Lowerer, expr: ts.CallExpression, loc: SrcLoc): IrExpr {
  if (
    expr.arguments.nodes.length < 1 ||
    expr.arguments.nodes.length > 3 ||
    expr.arguments.nodes.some(ts.isSpreadElement)
  ) {
    lowerer.noLowering(
      "fork with this argument shape",
      expr,
      "use fork(staticModulePath[, stringArgs][, inlineOptions])",
    );
  }
  const targetPath = staticForkModulePath(lowerer.program, expr.arguments.nodes[0]!);
  // The embedded target is keyed by the source it is built from: a fork
  // spelled `./child.js` selects child.ts when that is the file on disk, the
  // same substitution a relative import of `./child.js` gets.
  const targetSource = targetPath === null ? null : resolveWorkerEntrySource(targetPath);
  const targetId =
    targetSource === null
      ? undefined
      : lowerer.forkTargetIdByPath.get(tsgoPath(resolve(targetSource)));
  if (targetId === undefined) {
    lowerer.noLowering(
      "fork with a runtime-valued module path",
      expr.arguments.nodes[0]!,
      'resolve a relative worker with new URL("./worker.ts", import.meta.url) or fileURLToPath(...) and bind it to a const if needed',
    );
  }

  let argsNode: ts.Expression | undefined;
  let optsNode: ts.Expression | undefined;
  if (expr.arguments.nodes.length === 3) {
    argsNode = expr.arguments.nodes[1];
    optsNode = expr.arguments.nodes[2];
  } else if (expr.arguments.nodes.length === 2) {
    const second = expr.arguments.nodes[1]!;
    const secondType = lowerer.typeOf(second);
    const mapped = lowerer.mapTypeOf(secondType);
    if (
      lowerer.checker.isArrayType(secondType) ||
      lowerer.checker.isTupleType(secondType) ||
      (mapped?.kind === "array" && mapped.elem.kind === "string")
    ) {
      argsNode = second;
    } else {
      optsNode = second;
    }
  }
  if (optsNode !== undefined && !ts.isObjectLiteralExpression(optsNode)) {
    lowerer.noLowering(
      "fork with a non-literal options argument",
      optsNode,
      "pass cwd, env, execArgv, silent, stdio, serialization, and windowsHide in an inline object literal",
    );
  }

  let inMode: IrExpr = numLit(1, loc);
  let outMode: IrExpr = numLit(1, loc);
  let errMode: IrExpr = numLit(1, loc);
  let sawStdio = false;
  let stdioRefusal: IrExpr | null = null;
  let missingIpcRaise: IrExpr | null = null;
  let sawNullishScalar = false;
  let silent = false;
  // A runtime `silent` value (an optional boolean parameter): Node's fork
  // pipes every stdio slot when it is true and inherits when it is false.
  // The final modes choose at run time.
  let silentRuntime: IrExpr | null = null;
  let hasEnv: IrExpr = boolLit(false, loc);
  let envPairs: IrExpr = { kind: "arrayLit", elems: [], type: arrayOf(STRING), loc };
  let cwd: IrExpr = { kind: "strLit", value: "", type: STRING, loc };
  // Every option member's evaluation, in source order, exactly once: the
  // launch arguments cwd and env become, the binding of a runtime `silent`
  // value (the stdio modes read the binding, never the member again), and
  // the value of a member decided by its type (stdio, serialization,
  // execArgv) whose evaluation can be observed. Node evaluates the options
  // literal as written before fork reads it, so no member moves relative to
  // another, and a later member that changes what an earlier one reads
  // leaves the earlier value in place. A member written twice evaluates
  // both values; the earlier one's step becomes a plain evaluation (null:
  // nothing left to run).
  const optionSteps: (ChildEvalStep | null)[] = [];
  let cwdStep = -1;
  let envStep = -1;
  const memberEffects = (node: ts.Expression): void => {
    for (const value of optionMemberEffects(lowerer, node)) optionSteps.push({ effect: value });
  };
  // A superseded member's values still run at its own steps.
  const supersede = (at: number, values: readonly IrExpr[]): void => {
    if (at < 0) return;
    values.forEach((value, i) => {
      optionSteps[at + i] = isSafeToDiscard(value) ? null : { effect: value };
    });
  };

  const stdioMode = (node: ts.Expression, label: string): number => {
    const type = lowerer.typeOf(node);
    // A null/undefined entry takes spawn's default "pipe"; a null/undefined
    // scalar takes fork's own default, which the caller resolves once
    // `silent` is known (inherit unless silent, as Node's fork does for
    // every non-array, non-string stdio value).
    if (type.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)) return -1;
    const value = type.isStringLiteralType() ? type.value : null;
    if (value !== "ignore" && value !== "inherit" && value !== "pipe") {
      lowerer.noLowering(
        `fork with ${label} stdio`,
        node,
        '"ignore", "inherit", and "pipe" are the supported stdio modes',
      );
    }
    return value === "ignore" ? 0 : value === "inherit" ? 1 : 3;
  };

  if (optsNode && ts.isObjectLiteralExpression(optsNode)) {
    for (const property of optsNode.properties.nodes) {
      const member = optionMember(property);
      if (!member) {
        lowerer.noLowering(
          "fork with this options shape",
          property,
          "spreads and computed keys have no lowering — write each member inline",
        );
      }
      switch (member.name) {
        case "cwd":
          supersede(cwdStep, [cwd]);
          cwd = lowerBuiltinOptionalDefault(lowerer, member.value, STRING, strLit("", loc));
          cwdStep = optionSteps.length;
          optionSteps.push(7);
          break;
        case "env": {
          supersede(envStep, [hasEnv, envPairs]);
          const envOption = lowerOptionalEnvOption(lowerer, member.value, loc, true);
          if (envOption === null) {
            lowerer.noLowering(
              "fork with this env option",
              member.value,
              "pass a string-keyed object (spread process.env or build a Record<string, string>), or an optional parameter of one",
            );
          }
          hasEnv = envOption.hasEnv;
          envPairs = envOption.envPairs;
          envStep = optionSteps.length;
          optionSteps.push(5, 6);
          break;
        }
        case "silent": {
          const type = lowerer.typeOf(member.value);
          const parts = type.isUnionType() ? ts.constituentTypes(type) : [type];
          const present = parts.filter(
            (part) =>
              (part.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void)) === 0,
          );
          if (
            present.length < parts.length &&
            present.every((part) => (part.flags & ts.TypeFlags.BooleanLike) !== 0) &&
            isPureReadShape(member.value)
          ) {
            // Read once, here: the binding is what the stdio modes test, so
            // a later member that changes the value read cannot reach them.
            const read = lowerBuiltinOptionalDefault(
              lowerer,
              member.value,
              BOOL,
              boolLit(false, loc),
            );
            const held = lowerer.declareHiddenLocal("%forkSilent", BOOL);
            optionSteps.push({
              effect: {
                kind: "seqExpr",
                stmts: [{ kind: "varDecl", localId: held.id, init: read, loc }],
                result: numLit(0, loc),
                type: F64,
                loc,
              },
            });
            silentRuntime = varRef(held.id, BOOL, loc);
          } else if (member.value.kind === ts.SyntaxKind.TrueKeyword) {
            silent = true;
            silentRuntime = null;
          } else if (member.value.kind === ts.SyntaxKind.FalseKeyword) {
            silent = false;
            silentRuntime = null;
          } else {
            lowerer.noLowering(
              "fork with a non-literal silent option",
              member.value,
              "silent must be a boolean",
            );
          }
          break;
        }
        case "stdio": {
          if (ts.isArrayLiteralExpression(member.value)) {
            const entries = stdioLiteralEntries(lowerer, member.value);
            const verdict =
              entries === null ? null : stdioArrayVerdict(entries, { sync: false, fork: true });
            if (entries !== null && verdict !== null) {
              const evaluated = stdioEntryEval(lowerer, entries, 1, loc);
              optionSteps.push({ effect: evaluated.mode });
              const raise = stdioRaise(verdict, evaluated.read, loc, CHILD_T);
              if (verdict.kind === "missingIpc") missingIpcRaise = raise;
              else stdioRefusal = raise;
              sawStdio = true;
              break;
            }
            if (member.value.elements.nodes.length !== 4) {
              lowerer.noLowering(
                "fork with this stdio tuple",
                member.value,
                'use [stdin, stdout, stderr, "ipc"] with exactly four literal entries',
              );
            }
            const ipc = member.value.elements.nodes[3]!;
            const ipcType = lowerer.typeOf(ipc);
            if (!ipcType.isStringLiteralType() || ipcType.value !== "ipc") {
              lowerer.noLowering(
                "fork without a fourth-slot IPC channel",
                ipc,
                'the fourth stdio entry must be "ipc"',
              );
            }
            sawNullishScalar = false;
            const inEntry = stdioMode(member.value.elements.nodes[0]!, "stdin");
            const outEntry = stdioMode(member.value.elements.nodes[1]!, "stdout");
            const errEntry = stdioMode(member.value.elements.nodes[2]!, "stderr");
            inMode = numLit(inEntry === -1 ? 3 : inEntry, loc);
            outMode = numLit(outEntry === -1 ? 3 : outEntry, loc);
            errMode = numLit(errEntry === -1 ? 3 : errEntry, loc);
          } else {
            const mode = stdioMode(member.value, "scalar");
            sawNullishScalar = mode === -1;
            if (mode !== -1) inMode = outMode = errMode = numLit(mode, loc);
          }
          // The modes come from the entries' types; the entries themselves
          // still evaluate here, left to right.
          memberEffects(member.value);
          sawStdio = true;
          break;
        }
        case "serialization": {
          const type = lowerer.typeOf(member.value);
          if (!type.isStringLiteralType() || type.value !== "json") {
            lowerer.noLowering(
              "fork with non-JSON serialization",
              member.value,
              'the static IPC channel supports Node\'s default serialization or serialization: "json"',
            );
          }
          memberEffects(member.value);
          break;
        }
        case "execArgv":
          // Loader flags configure the Node executable. The native worker is
          // already compiled into this artifact, so no loader starts; the
          // value still evaluates where the member sits.
          memberEffects(member.value);
          break;
        case "windowsHide":
          // Node reads it on Windows only. This form binds no option
          // values, so a value whose evaluation can be observed is refused
          // by name instead of dropped.
          windowsOnlyOption(lowerer, "fork", member.name, property, member.value, null);
          break;
        default:
          lowerer.noLowering(
            `fork with the '${member.name}' option`,
            member.value,
            "cwd, env, execArgv, silent, stdio, serialization, and windowsHide are supported",
          );
      }
    }
  }
  const argv = lowerChildArgsArg(lowerer, argsNode, loc);
  const refusal = missingIpcRaise ?? stdioRefusal;
  if (refusal !== null) {
    const stmts: IrStmt[] = [];
    const hold = (name: string, value: IrExpr): IrExpr => {
      const local = lowerer.declareHiddenLocal(name, value.type);
      stmts.push({ kind: "varDecl", localId: local.id, init: value, loc });
      return varRef(local.id, value.type, loc);
    };
    const argsRef = hold("%forkArgs", argv);
    let cwdRef = cwd;
    const envRef = envPairs;
    let envHeld = false;
    for (const step of optionSteps) {
      if (step === null) continue;
      if (typeof step !== "object") {
        if (step === 5 && !envHeld) {
          hold("%forkEnvHas", hasEnv);
          envHeld = true;
        } else if (step === 7) cwdRef = hold("%forkCwd", cwd);
        continue;
      }
      stmts.push({ kind: "exprStmt", expr: step.effect, loc });
    }
    if (missingIpcRaise === null) {
      stmts.push({
        kind: "exprStmt",
        expr: {
          kind: "libCall",
          fn: "cp.checkArgs",
          args: [numLit(3, loc), strLit("", loc), argsRef, envRef, cwdRef],
          type: VOID,
          loc,
        },
        loc,
      });
    }
    return { kind: "seqExpr", stmts, result: refusal, type: CHILD_T, loc };
  }
  const silentModes = (): IrExpr =>
    silentRuntime === null
      ? numLit(silent ? 3 : 1, loc)
      : {
          kind: "ternary",
          cond: silentRuntime,
          then: numLit(3, loc),
          else_: numLit(1, loc),
          type: F64,
          loc,
        };
  if (sawNullishScalar) inMode = outMode = errMode = silentModes();
  if (!sawStdio) inMode = outMode = errMode = silentModes();

  return withChildArgsCheck(
    lowerer,
    {
      kind: "libCall",
      fn: "cp.fork",
      args: [numLit(targetId, loc), argv, inMode, outMode, errMode, hasEnv, envPairs, cwd],
      type: CHILD_T,
      loc,
    },
    3,
    (a) => ({ envPairs: a[6], cwd: a[7] }),
    loc,
    [0, 1, ...optionSteps.filter((step): step is ChildEvalStep => step !== null)],
  );
}

/** An exec/execFile callback whose parameters a JavaScript source or an
 * `any` annotation left untyped: the native call takes an
 * (Error | null, string, string) callback, so wrap it in a closure that
 * receives those and calls the program's function with each value
 * converted to the parameter type it declared. */
function adaptChildCallback(lowerer: Lowerer, callback: IrExpr, loc: SrcLoc): IrExpr {
  const cbT = callback.type;
  if (cbT.kind !== "func" || cbT.rest === true || cbT.params.length === 0) return callback;
  const nativeError: IrType = {
    kind: "union",
    unionId: lowerer.unions.intern([{ kind: "object", className: "%Error" }, { kind: "nullT" }]),
  };
  const nativeAll: IrType[] = [nativeError, STRING, STRING];
  const nativeParams = nativeAll.slice(0, cbT.params.length);
  if (cbT.params.every((p, i) => typeKey(p) === typeKey(nativeParams[i]!))) return callback;
  const nativeT = funcOf(nativeParams, VOID);
  const key = `cp.callback:${typeKey(cbT)}`;
  let name = lowerer.arrHofHelpers.get(key);
  if (name === undefined) {
    name = keyedHelperName(lowerer, "%cp.callback", key);
    lowerer.arrHofHelpers.set(key, name);
    const impl = `${name}.impl`;
    const captured: IrLocal = { id: "f.0", name: "f", type: cbT, mutable: false, boxed: true };
    const params: IrParam[] = nativeParams.map((t, i) => ({
      localId: `a.${i}`,
      name: `a${i}`,
      type: t,
    }));
    const ctx = newFnCtx(false, null, null, VOID);
    lowerer.fnStack.push(ctx);
    let args: IrExpr[];
    try {
      args = nativeParams.map((t, i) =>
        lowerer.coerceToExpected(varRef(params[i]!.localId, t, loc), cbT.params[i]!),
      );
    } finally {
      lowerer.fnStack.pop();
    }
    lowerer.liftedFns.push({
      name: impl,
      params,
      returnType: VOID,
      captures: [{ localId: captured.id, name: captured.name, type: cbT }],
      locals: [
        captured,
        ...params.map((p) => ({ id: p.localId, name: p.name, type: p.type, mutable: false })),
        ...ctx.locals,
      ],
      body: [
        {
          kind: "exprStmt",
          expr: {
            kind: "callValue",
            callee: varRef(captured.id, cbT, loc),
            args,
            type: VOID,
            loc,
          },
          loc,
        },
      ],
      loc,
    });
    lowerer.liftedFns.push({
      name,
      params: [{ localId: captured.id, name: captured.name, type: cbT }],
      returnType: nativeT,
      locals: [captured],
      body: [
        {
          kind: "return",
          value: { kind: "closure", fnName: impl, captures: [captured.id], type: nativeT, loc },
          loc,
        },
      ],
      loc,
    });
  }
  return { kind: "call", callee: name, args: [callback], type: nativeT, loc };
}

/** `execFile(file[, args][, options], callback)` — the asynchronous callback
 * slice. With `shell`, `exec(command[, options], callback)`: the command
 * line runs with /bin/sh -c, as execSync runs it, and failure messages show
 * the command line as Node's do. The child starts immediately with
 * stdin/stdout/stderr piped; the runtime captures both outputs and invokes
 * the error-first callback after settlement. The callback may ignore a suffix of `(error, stdout,
 * stderr)`, but every declared parameter must have the Node shape. Inline
 * `encoding: "utf8"`, a numeric `maxBuffer` (the limit applies to each
 * stream as in Node — 1 MiB without the option), `cwd`, `env`, `timeout`,
 * `killSignal`, `shell`, and the Windows-only members are accepted. The
 * deadline is Node's: at `timeout` the runtime destroys the capture streams
 * and sends `killSignal` (SIGTERM without one), and the callback reports
 * the exit's own status. Other options remain fenced until their lifecycle
 * can share this asynchronous core. */
export function lowerExecFileCall(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  loc: SrcLoc,
  shell = false,
): IrExpr {
  const what = shell ? "exec" : "execFile";
  if (
    expr.arguments.nodes.some(ts.isSpreadElement) ||
    expr.arguments.nodes.length < 2 ||
    expr.arguments.nodes.length > (shell ? 3 : 4)
  ) {
    lowerer.noLowering(
      `${what} with ${expr.arguments.nodes.length} arguments`,
      expr,
      shell
        ? "the supported callback forms are exec(command, callback) and exec(command, { encoding: 'utf8', maxBuffer: N }, callback)"
        : "the supported callback forms are execFile(file, callback), execFile(file, args, callback), and execFile(file, args, { encoding: 'utf8', maxBuffer: N }, callback)",
    );
  }
  const first = lowerer.lowerExprExpecting(expr.arguments.nodes[0]!, STRING);
  const callbackNode = expr.arguments.nodes[expr.arguments.nodes.length - 1]!;
  // exec already IS the shell form: /bin/sh -c <command>, execSync's
  // lowering (the runtime reads the command line back from argv[1] for
  // failure messages). execFile's `shell: true` below turns it into the
  // same shape, so the launch values are final only after the options.
  let execShell = false;
  // `cwd`, `env`, `timeout` and `killSignal` (the SCR_CHILD_CP_OPTIONS
  // build): the launch members the callback slice lacked.
  let cwd: IrExpr | null = null;
  let hasEnv: IrExpr = boolLit(false, loc);
  let envPairs: IrExpr | null = null;
  let timeout: IrExpr | null = null;
  let killSignal: IrExpr | null = null;
  let signal: IrExpr | null = null;
  let maxBuffer: IrExpr | null = null;
  // The options that are evaluated, as written: `cwd` is the launch's
  // fifth argument.
  const optionSteps: ChildEvalStep[] = [];
  const optionsNode =
    expr.arguments.nodes.length === (shell ? 3 : 4)
      ? expr.arguments.nodes[shell ? 1 : 2]
      : undefined;
  if (optionsNode) {
    const options = optionsNode;
    if (!ts.isObjectLiteralExpression(options)) {
      lowerer.noLowering(
        `${what} with a non-literal options argument`,
        options,
        "pass encoding and maxBuffer in an inline object literal",
      );
    }
    for (const property of options.properties.nodes) {
      const member = optionMember(property);
      if (!member)
        lowerer.noLowering(
          `${what} with this options shape`,
          property,
          "use plain encoding and maxBuffer properties without spreads or computed keys",
        );
      if (member.name === "encoding") {
        if (
          !ts.isStringLiteral(member.value) ||
          (member.value.text !== "utf8" && member.value.text !== "utf-8")
        ) {
          lowerer.noLowering(
            `${what} with a non-literal utf8 encoding`,
            member.value,
            "pass the literal 'utf8' or 'utf-8' (other expressions might have side effects)",
          );
        }
      } else if (member.name === "maxBuffer") {
        maxBuffer = lowerBuiltinOptionalDefault(
          lowerer,
          member.value,
          F64,
          numLit(1024 * 1024, loc),
        );
        optionSteps.push("limit");
      } else if (member.name === "cwd") {
        // Node's cwd is optional: an explicit undefined (an optional
        // parameter passed through) is the absent option, not a missing
        // string. The runtime reads "" as the inherited directory.
        cwd = lowerBuiltinOptionalDefault(lowerer, member.value, STRING, strLit("", loc));
        optionSteps.push(4);
      } else if (member.name === "env") {
        // A REPLACEMENT environment, as for spawn and spawnSync; `env: {}`
        // is an empty environment, not the inherited one, and an optional
        // env parameter's undefined arm inherits (the has-env slot stays
        // false).
        const envOption = lowerOptionalEnvOption(lowerer, member.value, loc);
        if (envOption === null) {
          lowerer.noLowering(
            `${what} with this env option`,
            member.value,
            "pass a string-keyed object (spread process.env or build a Record<string, string>), or an optional parameter of one",
          );
        }
        envPairs = envOption.envPairs;
        hasEnv = envOption.hasEnv;
        // The presence flag and the pairs are two reads of the same
        // optional value. Snapshot both here, at the env member's source
        // position: a later option expression may clear or set the holder.
        optionSteps.push(5, 6);
      } else if (member.name === "timeout") {
        // Node's validateTimeout (the runtime): an unsigned integer, or a
        // nullish value that means no deadline. The delay rides the
        // launch's eighth argument.
        // An optional timeout (number | undefined) is Node's absent
        // deadline; lower it as `value ?? 0` so its effects run where the
        // member sits and a present value keeps its runtime validation.
        // null is Node's absent deadline too (validateTimeout accepts a
        // nullish value), so the slot's default covers both arms.
        timeout = lowerBuiltinOptionalDefault(lowerer, member.value, F64, numLit(0, loc), true);
        optionSteps.push(7);
      } else if (member.name === "killSignal") {
        // sanitizeKillSignal's name form: a literal from Node's table
        // (the runtime's twin resolves it; SIGTERM without one).
        // The name comes from the value's type; the value itself still
        // evaluates where the member sits when that can be observed.
        const t = lowerer.typeOf(member.value);
        if (!(t.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined))) {
          if (!t.isStringLiteralType() || !isNodeSignalName(t.value)) {
            lowerer.noLowering(
              `${what} with this killSignal`,
              member.value,
              'a signal-name literal from Node\'s table ("SIGTERM", "SIGKILL", ...) is the supported form',
            );
          }
          killSignal = { kind: "strLit", value: t.value, type: STRING, loc };
          optionSteps.push(8);
        }
        for (const value of optionMemberEffects(lowerer, member.value)) {
          optionSteps.push({ effect: value });
        }
      } else if (member.name === "signal") {
        // Node validates the value at the launch (an AbortSignal instance)
        // and aborts the call through it; the value rides the checked-
        // dynamic lane so one runtime check covers every spelling.
        signal = lowerer.lowerExprExpecting(member.value, DYN);
        optionSteps.push(9);
      } else if (member.name === "windowsHide" || member.name === "windowsVerbatimArguments") {
        // Windows-only presentation and quoting: Node reads neither on
        // POSIX. This form binds no member values, so a value whose
        // evaluation could be observed has no place to run and is refused.
        windowsOnlyOption(lowerer, what, member.name, property, member.value, null);
      } else if (member.name === "shell" && !shell) {
        // Node's shell form: [file, ...args].join(" ") through /bin/sh -c.
        // exec itself already IS the shell form, so its member stays out.
        if (member.value.kind === ts.SyntaxKind.TrueKeyword) execShell = true;
        else if (member.value.kind !== ts.SyntaxKind.FalseKeyword) {
          lowerer.noLowering(
            `${what} with a non-literal shell option`,
            member.value,
            "shell must be a boolean literal",
          );
        }
      } else {
        lowerer.noLowering(
          `${what} option '${member.name}'`,
          property,
          "encoding: 'utf8', maxBuffer, cwd, env, timeout, killSignal, signal, windowsHide, windowsVerbatimArguments, and shell: true are the supported options in the callback form",
        );
      }
    }
  }
  // The launch values, final now that `shell: true` is known.
  const shellForm = shell || execShell;
  const cmd: IrExpr = shellForm ? { kind: "strLit", value: "/bin/sh", type: STRING, loc } : first;
  // Node joins [file, ...args] with single spaces for the shell form and
  // reports DEP0190 on stderr; the runtime's shell-command call does both.
  const shellArgsNode = expr.arguments.nodes.length >= 3 ? expr.arguments.nodes[1] : undefined;
  let shellCommand: IrExpr = first;
  if (execShell && !staticallyEmptyArgs(shellArgsNode)) {
    const file = lowerer.declareHiddenLocal("%shellFile", STRING);
    const list = lowerer.declareHiddenLocal("%shellArgs", arrayOf(STRING));
    const fileRef = varRef(file.id, STRING, loc);
    const listRef = varRef(list.id, arrayOf(STRING), loc);
    shellCommand = {
      kind: "seqExpr",
      stmts: [
        { kind: "varDecl", localId: file.id, init: first, loc },
        {
          kind: "varDecl",
          localId: list.id,
          init: lowerChildArgsArg(lowerer, shellArgsNode, loc),
          loc,
        },
        // Node validates the file (empty, NUL bytes) and each argument
        // (NUL bytes) BEFORE it joins them, so an empty file is the
        // ERR_INVALID_ARG_VALUE it throws, never a command run.
        {
          kind: "exprStmt",
          expr: {
            kind: "libCall",
            fn: "cp.checkArgs",
            args: [
              numLit(0, loc),
              fileRef,
              listRef,
              { kind: "arrayLit", elems: [], type: arrayOf(STRING), loc },
              strLit("", loc),
            ],
            type: VOID,
            loc,
          },
          loc,
        },
      ],
      result: {
        kind: "libCall",
        fn: "child.shellCommand",
        args: [fileRef, listRef],
        type: STRING,
        loc,
      },
      type: STRING,
      loc,
    };
  }
  let argv: IrExpr;
  if (shellForm) {
    argv = {
      kind: "arrayLit",
      elems: [{ kind: "strLit", value: "-c", type: STRING, loc }, shellCommand],
      type: arrayOf(STRING),
      loc,
    };
  } else {
    argv = lowerChildArgsArg(
      lowerer,
      expr.arguments.nodes.length >= 3 ? expr.arguments.nodes[1] : undefined,
      loc,
    );
  }

  const callback = lowerer.lowerExpr(callbackNode);
  if (
    callback.type.kind !== "func" ||
    callback.type.rest === true ||
    callback.type.params.length > 3
  ) {
    lowerer.unsupported(
      "SC1090",
      callbackNode,
      `${what} callbacks take (error), (error, stdout), (error, stdout, stderr), or no parameters`,
    );
  }
  if (callback.type.ret.kind !== "void") {
    lowerer.unsupported(
      "SC1090",
      callbackNode,
      `${what} callbacks returning a value (make the callback body a block, or return nothing)`,
    );
  }
  const errorParam = callback.type.params[0];
  if (errorParam !== undefined) {
    const def = errorParam.kind === "union" ? lowerer.unions.get(errorParam.unionId) : undefined;
    const valid =
      errorParam.kind === "dyn" ||
      (!!def &&
        def.arms.length === 2 &&
        def.arms.some((arm) => arm.kind === "nullT") &&
        def.arms.some((arm) => arm.kind === "object" && arm.className === "%Error"));
    if (!valid) {
      lowerer.unsupported(
        "SC1090",
        callbackNode,
        `${what} callbacks whose first parameter is not 'Error | null' (got '${lowerer.fmt(errorParam)}')`,
      );
    }
  }
  for (let i = 1; i < callback.type.params.length; i++) {
    const param = callback.type.params[i]!;
    if (param.kind !== "string" && param.kind !== "dyn") {
      lowerer.unsupported(
        "SC1090",
        callbackNode,
        `${what} callbacks whose ${i === 1 ? "stdout" : "stderr"} parameter is not 'string'`,
      );
    }
  }
  const nativeCallback = adaptChildCallback(lowerer, callback, locOf(callbackNode));
  // exec's first argument is Node's `command`; execFile's is its `file`,
  // in the shell launch too.
  const form: ChildLaunchForm = shell ? 1 : execShell ? 2 : 0;
  // The source evaluates the file or command, the argument list, the
  // options as written, and the callback last.
  const sourceOrder: ChildEvalStep[] = [0, 1, ...optionSteps, 2];
  if (envPairs !== null || timeout !== null || killSignal !== null || signal !== null) {
    // The full option shape (the SCR_CHILD_CP_OPTIONS build): env REPLACES
    // the environment (the flag says whether it is present at all),
    // timeoutMs 0 means no deadline, and "" is the SIGTERM default.
    const args: IrExpr[] = [
      cmd,
      argv,
      nativeCallback,
      boolLit(shellForm, loc),
      cwd ?? strLit("", loc),
      hasEnv,
      envPairs ?? { kind: "arrayLit", elems: [], type: arrayOf(STRING), loc },
      timeout ?? numLit(0, loc),
      killSignal ?? strLit("", loc),
      signal ?? dynUndefinedExpr(loc),
      boolLit(signal !== null, loc),
    ];
    return withChildArgsCheck(
      lowerer,
      { kind: "libCall", fn: "cp.execFileOpts", args, type: CHILD_T, loc },
      form,
      (a) => ({
        cwd: a[4],
        envPairs: a[6],
        maxBuffer: armedMaxBuffer(maxBuffer, false),
      }),
      loc,
      sourceOrder,
    );
  }
  if (cwd !== null) {
    return withChildArgsCheck(
      lowerer,
      {
        kind: "libCall",
        fn: "cp.execFileCwd",
        args: [cmd, argv, nativeCallback, boolLit(shellForm, loc), cwd],
        type: CHILD_T,
        loc,
      },
      form,
      (a) => ({ cwd: a[4], maxBuffer: armedMaxBuffer(maxBuffer, false) }),
      loc,
      sourceOrder,
    );
  }
  return withChildArgsCheck(
    lowerer,
    {
      kind: "libCall",
      fn: "cp.execFile",
      args: [cmd, argv, nativeCallback, boolLit(shellForm, loc)],
      type: CHILD_T,
      loc,
    },
    form,
    () => ({ maxBuffer: armedMaxBuffer(maxBuffer, false) }),
    loc,
    sourceOrder,
  );
}
