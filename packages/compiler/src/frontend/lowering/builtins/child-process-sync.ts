import { keyedHelperName } from "../stable-names.js";
import { knownBufEncoding } from "../containers/bytes.js";
import { lowerOptionalEnvOption } from "./environment.js";
import {
  armedMaxBuffer,
  type ChildEvalStep,
  encodingNameValue,
  lowerChildArgsArg,
  lowerDynamicInput,
  optionMemberEffect,
  optionMemberEffects,
  optionMemberHasNoValue,
  stdioArrayVerdict,
  stdioEntryEval,
  stdioLiteralEntries,
  stdioRaise,
  windowsOnlyOption,
  withChildArgsCheck,
} from "./child-process.js";
import { boolLit, numLit, strLit, varRef } from "../../../ir/build.js";
import { InternalCompilerError } from "../../../errors.js";
import * as ts from "../../ts7/adapter.js";
import { type Lowerer } from "../lowerer.js";
import { conditionalSpreadOf } from "../expressions/object-literals.js";
import { isSafeToDiscard } from "../expressions/evaluation-safety.js";
import { ensureBool } from "../lower-exprs.js";
import {
  BOOL,
  BYTES_U8,
  DYN,
  F64,
  isUnitType,
  type IrExpr,
  type IrStmt,
  type IrType,
  STRING,
  type SrcLoc,
  UNDEFINED_T,
  VOID,
  arrayOf,
} from "../../../ir/ir.js";
import { isPureReadShape, lowerBuiltinOptionalDefault, optionMember } from "./arguments.js";

/** `execFileSync(file, args?, options?)` / `execSync(command, options?)`
 * → the ONE cp.execSync libCall. execSync wraps the command in
 * `/bin/sh -c` (Node's shell semantics — a single command string, no
 * args array); execFileSync runs the file directly with its args. The
 * options object, when present, must be an object LITERAL whose members
 * are drawn from the honestly-implemented set — `encoding` (must be the
 * "utf8"/"utf-8" literal, like spawnSync — outputs are captured utf8),
 * `cwd`, `env`, `input`, `timeout`, `stdio` (the "pipe"/"ignore"
 * string form or a 3-tuple of those), `maxBuffer` (both outputs together;
 * Node's 1 MiB without it, 0 for no limit), `killSignal` (accepted only as the
 * SIGTERM default), `windowsHide`/`shell:false` on execFileSync (Node
 * no-ops here). Every other member (a non-default killSignal, shell:true
 * on execFileSync, ...) fences by name. */
/** Whether a runtime `shell` value can only be a flag: a boolean, or a
 * union whose every arm is boolean, null or undefined. */
function isBooleanShellType(lowerer: Lowerer, type: IrType): boolean {
  if (type.kind === "bool") return true;
  if (type.kind !== "union") return false;
  const def = lowerer.unions.get(type.unionId);
  return def !== undefined && def.arms.every((arm) => arm.kind === "bool" || isUnitType(arm));
}

export function lowerExecSyncCall(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  shell: boolean,
  loc: SrcLoc,
): IrExpr {
  if (expr.arguments.nodes.some(ts.isSpreadElement)) {
    lowerer.noLowering(`${shell ? "execSync" : "execFileSync"} with a spread call`, expr);
  }
  const cmd = lowerer.lowerExprExpecting(expr.arguments.nodes[0]!, STRING);
  // execSync: /bin/sh -c <command>; execFileSync: file + its args list.
  let argvExpr: IrExpr;
  let optsNode: ts.Expression | undefined;
  if (shell) {
    if (expr.arguments.nodes.length > 2) {
      lowerer.noLowering(
        "execSync with this argument shape",
        expr,
        "the supported form is execSync(command, options?)",
      );
    }
    argvExpr = {
      kind: "arrayLit",
      elems: [{ kind: "strLit", value: "-c", type: STRING, loc }, cmd],
      type: arrayOf(STRING),
      loc,
    };
    optsNode = expr.arguments.nodes[1];
  } else {
    if (expr.arguments.nodes.length > 3) {
      lowerer.noLowering(
        "execFileSync with this argument shape",
        expr,
        "the supported form is execFileSync(file, args?, options?)",
      );
    }
    argvExpr = lowerChildArgsArg(lowerer, expr.arguments.nodes[1], loc);
    optsNode = expr.arguments.nodes[2];
  }
  // The shell command itself is /bin/sh; the "command" string rides as
  // the argv[1] the display formatter reads.
  let cmdArg: IrExpr = shell ? { kind: "strLit", value: "/bin/sh", type: STRING, loc } : cmd;
  // execFileSync's `shell: true`: Node joins the file and its arguments
  // and hands the string to /bin/sh, and reports DEP0190 once when there
  // are arguments to concatenate.
  let shellEnabled = false;
  // A `shell` member whose value is read at the call: the launch branches
  // between the direct spawn and the `/bin/sh -c` join at run time. The
  // value evaluates with the other launch arguments, after the file and
  // the args, so it must be the FIRST member.
  let shellRuntime: { heldId: string; heldType: IrType; node: ts.Expression } | null = null;
  let shellAdaptArgs: ((held: readonly IrExpr[]) => readonly IrExpr[]) | null = null;
  let shellDeriveStep: ChildEvalStep | null = null;
  let shellBool: IrExpr | null = null;
  let shellPathRef: IrExpr | null = null;
  let memberBeforeShell = false;

  const emptyStr: IrExpr = { kind: "strLit", value: "", type: STRING, loc };
  const emptyPairs: IrExpr = { kind: "arrayLit", elems: [], type: arrayOf(STRING), loc };

  // Defaults: no shell input, inherit cwd/env, no timeout, capture
  // stdout (mode 1), capture+echo stderr (mode 0 — Node's inheritStderr).
  // hasInput carries the input option's PRESENCE separately: undefined
  // means the option is absent (no stdin pipe), distinct from "" (pipe
  // empty stdin — immediate EOF), Node's exact reading of the member.
  let input: IrExpr = emptyStr;
  let hasInput: IrExpr = boolLit(false, loc);
  // A checked-dynamic input's stdio[0] refusal: Node raises it after every
  // other option is known, so it rides the launch's checks.
  let inputCheck: IrStmt | null = null;
  let stdioRefusal: IrStmt[] | null = null;
  let cwd: IrExpr = emptyStr;
  let hasEnv: IrExpr = boolLit(false, loc);
  let envPairs: IrExpr = emptyPairs;
  let timeout: IrExpr = numLit(0, loc);
  let maxBuffer: IrExpr | null = null;
  // The options that are evaluated, as written, by the launch arguments
  // each one becomes ("limit": the limit is not one of them).
  const optionSteps: ChildEvalStep[] = [];
  let stdoutMode = 1;
  let stderrMode = 0;
  let stdinInherit = false;
  // Node's encoding option: the name the STRING result decodes with (a
  // folded canonical spelling, or a value read at the call), or null for
  // the Buffer result (no option, "buffer", null/undefined).
  let encoding: IrExpr | null = null;
  // Where the current env's launch arguments (6 and 7) sit in optionSteps,
  // or -1. A later env (a member or a conditional spread) replaces them, and
  // the earlier value then stays a step of its own at its position, bound
  // to hidden locals: it still evaluates exactly once, and a spread whose
  // arm is not taken falls back to it.
  let envStep = -1;
  // The value of a member the launch does not read (`windowsHide`,
  // execSync's `shell`) whose evaluation can be observed (a call, a
  // getter) is a step of its own: with one, the command, the arguments
  // and every member are evaluated where they sit, as Node does; without
  // one the call is built as before.
  const evaluated = (node: ts.Expression): void => {
    const effect = optionMemberEffect(lowerer, node);
    if (effect !== null) optionSteps.push({ effect });
  };
  const bindStep = (localId: string, init: IrExpr): ChildEvalStep => ({
    effect: {
      kind: "seqExpr",
      stmts: [{ kind: "varDecl", localId, init, loc }],
      result: numLit(0, loc),
      type: F64,
      loc,
    },
  });
  const holdEarlierEnv = (): void => {
    if (envStep < 0) return;
    const has = lowerer.declareHiddenLocal("%cpEnvHas", BOOL);
    const pairs = lowerer.declareHiddenLocal("%cpEnvPairs", arrayOf(STRING));
    optionSteps[envStep] = bindStep(has.id, hasEnv);
    optionSteps[envStep + 1] = bindStep(pairs.id, envPairs);
    hasEnv = varRef(has.id, BOOL, loc);
    envPairs = varRef(pairs.id, arrayOf(STRING), loc);
  };
  // A member decided by its type (a stdio, encoding or killSignal literal,
  // a nullish encoding) still evaluates where it sits, as Node evaluates
  // the options literal: an observable value is a step of its own.
  const evaluateFor = (node: ts.Expression): void => {
    for (const value of optionMemberEffects(lowerer, node)) optionSteps.push({ effect: value });
  };

  if (optsNode) {
    if (!ts.isObjectLiteralExpression(optsNode)) {
      // A TYPED options VALUE (the interned exec-options record —
      // ExecFileSyncOptionsWithStringEncoding consts and runner params,
      // the windows-ca idiom): members read at RUNTIME. cwd/input/
      // timeout default like the literal path when the field holds
      // undefined; stdio modes compute through an interned helper that
      // validates the runtime strings ("pipe"/"ignore", the same bounds
      // as the literal path — anything else throws a catchable
      // TypeError, as does a non-utf8 runtime encoding: outputs are
      // captured utf8, and mislabeling them without an error would be worse).
      const runtime = lowerExecSyncRuntimeOptions(lowerer, expr, shell, optsNode, loc);
      if (runtime) {
        return withChildArgsCheck(
          lowerer,
          {
            kind: "libCall",
            fn: "cp.execSync",
            args: [
              cmdArg,
              argvExpr,
              boolLit(shell, loc),
              runtime.input,
              runtime.hasInput,
              runtime.cwd,
              boolLit(false, loc),
              emptyPairs,
              runtime.timeout,
              runtime.stdoutMode,
              runtime.stderrMode,
              runtime.encoding,
            ],
            type: STRING,
            loc,
          },
          shell ? 1 : 0,
          (a) => ({
            cwd: a[5],
            envPairs: a[7],
            maxBuffer: armedMaxBuffer(runtime.maxBuffer, true),
          }),
          loc,
        );
      }
      lowerer.noLowering(
        `${shell ? "execSync" : "execFileSync"} with a non-literal options argument`,
        optsNode,
        "pass the options inline so each member can be checked",
      );
    }
    // stdio member: a single string ("pipe"/"ignore"/"inherit") sets all
    // three, a 3-tuple literal sets each fd. Parsed first so an explicit
    // stderr turns off the echo. "inherit" hands the child the parent's
    // fd (stdout mode 2 / stderr mode 3 / stdin as stdout's bit 4 —
    // scr_runtime.h); nothing captures on an inherited stream, so the
    // call's RESULT is "" where Node answers null (SEMANTICS.md — the
    // mutate-the-terminal spelling discards it).
    const applyStdio = (node: ts.Expression): void => {
      if (ts.isArrayLiteralExpression(node)) {
        const entries = stdioLiteralEntries(lowerer, node);
        const verdict =
          entries === null ? null : stdioArrayVerdict(entries, { sync: true, fork: false });
        if (entries !== null && verdict !== null) {
          const evaluated = stdioEntryEval(lowerer, entries, 0, loc);
          if (!evaluated.pure) optionSteps.push({ effect: evaluated.mode });
          stdioRefusal = [
            { kind: "exprStmt", expr: stdioRaise(verdict, evaluated.read, loc), loc },
          ];
          return;
        }
      }
      const modeOf = (v: string, fd: 0 | 1 | 2): void => {
        if (v === "pipe") {
          if (fd === 2) stderrMode = 1; // capture, no echo
          return;
        }
        if (v === "ignore") {
          if (fd === 1) stdoutMode = 0;
          if (fd === 2) stderrMode = 2;
          return;
        }
        if (v === "inherit") {
          if (fd === 0) stdinInherit = true;
          if (fd === 1) stdoutMode = 2;
          if (fd === 2) stderrMode = 3;
          return;
        }
        lowerer.noLowering(
          `${shell ? "execSync" : "execFileSync"} with stdio "${v}"`,
          node,
          '"pipe", "ignore", and "inherit" are the supported stdio modes',
        );
      };
      const t = lowerer.typeOf(node);
      if (t.isStringLiteralType()) {
        modeOf(t.value, 0);
        modeOf(t.value, 1);
        modeOf(t.value, 2);
        evaluateFor(node);
        return;
      }
      if (ts.isArrayLiteralExpression(node) && node.elements.nodes.length === 3) {
        node.elements.nodes.forEach((el, i) => {
          const et = lowerer.typeOf(el);
          if (!et.isStringLiteralType()) {
            lowerer.noLowering(
              `${shell ? "execSync" : "execFileSync"} stdio tuple entries beyond string literals`,
              el,
            );
          }
          modeOf(et.value, i as 0 | 1 | 2);
        });
        evaluateFor(node);
        return;
      }
      lowerer.noLowering(
        `${shell ? "execSync" : "execFileSync"} with this stdio option`,
        node,
        'stdio takes a "pipe"/"ignore" literal or a 3-tuple of those',
      );
    };

    for (const p of optsNode.properties.nodes) {
      // The conditional-spread idiom carrying `env` — the openssl-runner
      // shape: `...(c ? { env: { ...process.env, ...extra } } : {})`
      // (either orientation). The condition evaluates ONCE and picks
      // between two copies of the exec call — one with the env pairs
      // (built lazily in that arm, where tsc's narrowing of the
      // condition holds), one inheriting — exactly the spread's
      // semantics (lowerExecSyncCall's tail builds the ternary).
      if (ts.isSpreadAssignment(p)) {
        const cs = conditionalSpreadOf(p.expression);
        if (
          cs !== null &&
          cs !== "unsupported" &&
          cs.props.length === 1 &&
          cs.props[0]!.name.text === "env" &&
          ts.isPropertyAssignment(cs.props[0]!)
        ) {
          // The carried arm's value may be absent too: the spread still
          // sets `env`, so Node's `!options.env` reads the value. The
          // spread is a step where it is written, after the command and
          // the arguments: its condition, then the taken arm's value. An
          // arm that is not taken leaves the env written before it.
          holdEarlierEnv();
          const carried = lowerOptionalEnvOption(
            lowerer,
            (cs.props[0] as ts.PropertyAssignment).initializer,
            loc,
            true,
          );
          if (carried === null) {
            lowerer.noLowering(
              `${shell ? "execSync" : "execFileSync"} with this env option`,
              (cs.props[0] as ts.PropertyAssignment).initializer,
              "pass a string-keyed object (spread process.env or build a Record<string, string>), or an optional parameter of one",
            );
          }
          const cond = lowerer.lowerCondition(cs.cond);
          const taken = lowerer.declareHiddenLocal("%cpEnvSpreadTaken", BOOL);
          const has = lowerer.declareHiddenLocal("%cpEnvSpreadHas", BOOL);
          const takenRef = (): IrExpr => varRef(taken.id, BOOL, loc);
          optionSteps.push({
            effect: {
              kind: "seqExpr",
              stmts: [
                {
                  kind: "varDecl",
                  localId: taken.id,
                  init: cs.whenTrue
                    ? cond
                    : {
                        kind: "ternary",
                        cond,
                        then: boolLit(false, loc),
                        else_: boolLit(true, loc),
                        type: BOOL,
                        loc,
                      },
                  loc,
                },
                {
                  kind: "varDecl",
                  localId: has.id,
                  init: {
                    kind: "ternary",
                    cond: takenRef(),
                    then: carried.hasEnv,
                    else_: hasEnv,
                    type: BOOL,
                    loc,
                  },
                  loc,
                },
              ],
              result: numLit(0, loc),
              type: F64,
              loc,
            },
          });
          hasEnv = varRef(has.id, BOOL, loc);
          // The pairs build only in the taken arm, where the condition's
          // narrowing holds and the held value exists.
          envPairs = {
            kind: "ternary",
            cond: takenRef(),
            then: carried.envPairs,
            else_: envPairs,
            type: arrayOf(STRING),
            loc,
          };
          envStep = optionSteps.length;
          optionSteps.push(6, 7);
          continue;
        }
        lowerer.noLowering(
          `${shell ? "execSync" : "execFileSync"} with this options spread`,
          p,
          "the one supported spread is the conditional `...(c ? { env: ... } : {})` (either orientation) — write other members inline",
        );
      }
      const m = optionMember(p);
      if (!m) {
        lowerer.noLowering(
          `${shell ? "execSync" : "execFileSync"} with this options shape`,
          p,
          "spreads and computed keys have no lowering — write each member inline",
        );
      }
      const member = m.name;
      if (member !== "shell") memberBeforeShell = true;
      switch (member) {
        case "encoding": {
          // Node's normalizeExecArgs: null/undefined and "buffer" select
          // the Buffer result; any other value names a Buffer encoding
          // the STRING result decodes with — a folded literal, or a
          // BufferEncoding-typed value read at the call.
          const t = lowerer.typeOf(m.value);
          if (t.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)) {
            // The Buffer result; the value still evaluates where it sits.
            evaluateFor(m.value);
            break;
          }
          const what = shell ? "execSync" : "execFileSync";
          if (t.isStringLiteralType()) {
            if (t.value === "buffer") {
              // Node's normalizing of "buffer".
              evaluateFor(m.value);
              break;
            }
            const lit = knownBufEncoding(t.value);
            if (lit === undefined) {
              lowerer.noLowering(
                `${what} with encoding "${t.value}"`,
                m.value,
                'a Buffer encoding name (or "buffer"/null for the Buffer result) is the supported encoding option',
              );
            }
            encoding = strLit(lit, loc);
            evaluateFor(m.value);
          } else {
            encoding = encodingNameValue(lowerer, what, m.value);
            // A value read at the call is the launch's last argument: its
            // evaluation sits where the member does among the others.
            optionSteps.push(11);
          }
          break;
        }
        case "cwd":
          cwd = lowerBuiltinOptionalDefault(lowerer, m.value, STRING, strLit("", loc));
          optionSteps.push(5);
          break;
        case "input": {
          // Node's exact member semantics: the undefined arm means the
          // option is ABSENT (no stdin pipe), "" pipes EMPTY stdin (the
          // child reads immediate EOF). A union-typed value re-reads for
          // the presence test (the readOpt discipline), so only pure reads
          // qualify — the `options?.input` shape verbatim. A
          // checked-dynamic value follows Node's stdio[0] rule: truthy
          // means present (a string carries the text; anything else is
          // refused after the launch's other checks), falsy means absent.
          if (lowerer.typeOf(m.value).flags & ts.TypeFlags.Undefined) {
            // `input: undefined` — Node treats the member as absent.
            break;
          }
          const it = lowerer.mapTypeOf(lowerer.typeOf(m.value));
          const uTag = it?.kind === "union" ? lowerer.armTag(it.unionId, UNDEFINED_T) : -1;
          const sTag = it?.kind === "union" ? lowerer.armTag(it.unionId, STRING) : -1;
          if (it?.kind === "union" && uTag >= 0 && sTag >= 0) {
            if (!isPureReadShape(m.value)) {
              lowerer.noLowering(
                `${shell ? "execSync" : "execFileSync"} with a computed optional input`,
                m.value,
                "the undefined test re-reads the expression — bind the input to a const first",
              );
            }
            optionSteps.push(3, 4);
            const read = lowerer.lowerExpr(m.value);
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
            break;
          }
          // The LOWERED value decides a checked-dynamic member: `any` has
          // no mapped type of its own, and an assertion keeps the value's
          // own kind. Node's stdio[0] rule applies there (see
          // lowerDynamicInput), with the type refusal raised only after the
          // launch's other checks.
          const readValue = lowerer.lowerExpr(m.value);
          if (readValue.type.kind === "dyn") {
            const dynamic = lowerDynamicInput(lowerer, m.value, readValue, loc);
            optionSteps.push({
              effect: {
                kind: "seqExpr",
                stmts: dynamic.stmts,
                result: numLit(0, loc),
                type: F64,
                loc,
              },
            });
            input = dynamic.input;
            hasInput = dynamic.hasInput;
            inputCheck = dynamic.check;
            break;
          }
          if (isUnitType(readValue.type)) {
            // A null or undefined value is an ABSENT option; the expression
            // still evaluates for its side effects.
            if (!isSafeToDiscard(readValue)) optionSteps.push({ effect: readValue });
            break;
          }
          optionSteps.push(3, 4);
          input = lowerer.coerceInto(m.value, readValue, STRING);
          hasInput = boolLit(true, loc);
          break;
        }
        case "env": {
          const envOption = lowerOptionalEnvOption(lowerer, m.value, loc);
          if (envOption === null) {
            lowerer.noLowering(
              `${shell ? "execSync" : "execFileSync"} with this env option`,
              m.value,
              "pass a string-keyed object (spread process.env or build a Record<string, string>), or an optional parameter of one",
            );
          }
          // A later inline env member overrides an earlier one or an
          // earlier conditional spread (JS object-literal order), whose
          // evaluation stays in place.
          holdEarlierEnv();
          hasEnv = envOption.hasEnv;
          envPairs = envOption.envPairs;
          envStep = optionSteps.length;
          optionSteps.push(6, 7);
          break;
        }
        case "timeout":
          timeout = lowerBuiltinOptionalDefault(lowerer, m.value, F64, numLit(0, loc));
          optionSteps.push(8);
          break;
        case "stdio":
          applyStdio(m.value);
          break;
        case "maxBuffer":
          maxBuffer = lowerBuiltinOptionalDefault(lowerer, m.value, F64, numLit(1024 * 1024, loc));
          optionSteps.push("limit");
          break;
        case "killSignal": {
          const t = lowerer.typeOf(m.value);
          if (!t.isStringLiteralType() || t.value !== "SIGTERM") {
            lowerer.noLowering(
              `${shell ? "execSync" : "execFileSync"} with a non-default killSignal`,
              m.value,
              "only the SIGTERM default is implemented for the timeout kill",
            );
          }
          evaluateFor(m.value);
          break;
        }
        case "windowsHide":
          // Node reads it on Windows only; the value is still evaluated
          // where the member sits.
          windowsOnlyOption(
            lowerer,
            shell ? "execSync" : "execFileSync",
            member,
            p,
            m.value,
            (value) => optionSteps.push({ effect: value }),
          );
          break;
        case "shell":
          if (shell) {
            evaluated(m.value);
          } else {
            const t = lowerer.typeOf(m.value);
            const literal =
              t.flags & ts.TypeFlags.BooleanLiteral ? lowerer.checker.typeToString(t) : null;
            if (literal === "false" || literal === "true") {
              // The value is evaluated where it sits, as Node does: an
              // expression whose type narrows to the literal (a validation
              // helper returning `true`) still runs, and its effects are
              // ordered with the other launch arguments.
              evaluated(m.value);
              if (literal === "true") shellEnabled = true; // false is the default
            } else if (memberBeforeShell) {
              lowerer.noLowering(
                "execFileSync with a runtime shell option after another option",
                m.value,
                "write shell first in the options object so the launch arguments keep Node's order",
              );
            } else if (optionMemberHasNoValue(lowerer, m.value)) {
              // A conditional whose arms carry no value (`shell: flag ?
              // noteA() : noteB()`): the member is an absent shell, as null
              // and undefined are, and its branches still run where it sits.
              const effect = optionMemberEffect(lowerer, m.value);
              if (effect !== null) optionSteps.push({ effect });
              shellRuntime = { heldId: "", heldType: UNDEFINED_T, node: m.value };
            } else {
              // The value evaluates at its member position, as Node
              // evaluates the options object; its meaning and validation
              // run after every member (see the derivation below).
              const raw = lowerer.lowerExpr(m.value);
              if (isUnitType(raw.type)) {
                // `shell: null` / `shell: undefined`: no shell, and the
                // value needs no slot. An expression that still has effects
                // evaluates at its member position.
                if (!isSafeToDiscard(raw)) optionSteps.push({ effect: raw });
                shellRuntime = { heldId: "", heldType: raw.type, node: m.value };
              } else {
                const held = lowerer.declareHiddenLocal("%cpShellValue", raw.type);
                optionSteps.push({
                  effect: {
                    kind: "seqExpr",
                    stmts: [{ kind: "varDecl", localId: held.id, init: raw, loc }],
                    result: { kind: "numLit", value: 0, type: F64, loc },
                    type: F64,
                    loc,
                  },
                });
                shellRuntime = { heldId: held.id, heldType: raw.type, node: m.value };
              }
            }
          }
          break;
        default:
          lowerer.noLowering(
            `${shell ? "execSync" : "execFileSync"} option '${member}'`,
            p,
            "encoding, cwd, env, input, timeout, stdio, and maxBuffer are the supported options",
          );
      }
    }
  }

  // execFileSync(file, args, { shell: true }): Node's normalizeSpawnArguments
  // joins file and args with single spaces (unescaped) and runs the string
  // through /bin/sh -c, which is exactly execSync's launch. The runtime's
  // shell-command helper reports DEP0190 once when args is non-empty. The
  // args expression evaluates once into a hidden local so both reads see it.
  if (shellEnabled) {
    // JavaScript evaluates file(), then args(), then the options. The
    // launch's first argument evaluates the file into a local (and answers
    // the shell's path), so the SECOND argument's args() runs after it.
    const heldFile = lowerer.declareHiddenLocal("%cpShellFile", cmd.type);
    const fileRef = varRef(heldFile.id, cmd.type, loc);
    const held = lowerer.declareHiddenLocal("%cpShellArgs", argvExpr.type);
    const argsRef = varRef(held.id, argvExpr.type, loc);
    const joined: IrExpr = {
      kind: "libCall",
      fn: "child.shellCommand",
      args: [fileRef, argsRef],
      type: STRING,
      loc,
    };
    // Node validates the FILE and the arguments before it joins them, so the
    // user's file (held by the first launch slot) and args are checked here,
    // not the /bin/sh launch's command. An empty file must be Node's
    // ERR_INVALID_ARG_VALUE, not an argument run as the command.
    const fileArgsCheck: IrStmt = {
      kind: "exprStmt",
      expr: {
        kind: "libCall",
        fn: "cp.checkArgs",
        args: [
          numLit(0, loc),
          fileRef,
          argsRef,
          { kind: "arrayLit", elems: [], type: arrayOf(STRING), loc },
          { kind: "strLit", value: "", type: STRING, loc },
        ],
        type: VOID,
        loc,
      },
      loc,
    };
    const command: IrExpr = {
      kind: "seqExpr",
      stmts: [{ kind: "varDecl", localId: held.id, init: argvExpr, loc }, fileArgsCheck],
      result: joined,
      type: STRING,
      loc,
    };
    cmdArg = {
      kind: "seqExpr",
      stmts: [{ kind: "varDecl", localId: heldFile.id, init: cmd, loc }],
      result: { kind: "strLit", value: "/bin/sh", type: STRING, loc },
      type: STRING,
      loc,
    };
    argvExpr = {
      kind: "arrayLit",
      elems: [{ kind: "strLit", value: "-c", type: STRING, loc }, command],
      type: arrayOf(STRING),
      loc,
    };
  }

  if (shellRuntime !== null) {
    // The shell value itself evaluated at its member position (the effect
    // step above). Its meaning and validation run now, after every option
    // member and before the launch's checks: a string names the shell
    // executable, a boolean flags the shell, null and undefined mean none,
    // and anything else is Node's ERR_INVALID_ARG_TYPE. A truthy invalid
    // value never enables a shell.
    const hasHeldValue = shellRuntime.heldId !== "";
    const shellValueRef: IrExpr = hasHeldValue
      ? varRef(shellRuntime.heldId, shellRuntime.heldType, loc)
      : { kind: "numLit", value: 0, type: F64, loc };
    const flag = lowerer.declareHiddenLocal("%cpShellFlag", BOOL, true);
    const flagRef = varRef(flag.id, BOOL, loc);
    const shellPath = lowerer.declareHiddenLocal("%cpShellPath", STRING, true);
    const pathRef = varRef(shellPath.id, STRING, loc);
    const flagInit: IrStmt & { kind: "varDecl" } = {
      kind: "varDecl",
      localId: flag.id,
      init: boolLit(false, loc),
      loc,
    };
    const pathInit: IrStmt & { kind: "varDecl" } = {
      kind: "varDecl",
      localId: shellPath.id,
      init: strLit("/bin/sh", loc),
      loc,
    };
    const statements: IrStmt[] = [flagInit, pathInit];
    const t = shellRuntime.heldType;
    const assign = (localId: string, value: IrExpr): IrStmt => ({
      kind: "assign",
      localId,
      value,
      loc,
    });
    const typeFail: IrStmt = {
      kind: "exprStmt",
      expr: {
        kind: "libCall",
        fn: "error.propTypeThrow",
        args: [
          strLit("options.shell", loc),
          strLit("one of type boolean or string", loc),
          t.kind === "dyn"
            ? shellValueRef
            : { kind: "dynFrom", value: shellValueRef, type: DYN, loc },
        ],
        type: VOID,
        loc,
      },
      loc,
    };
    if (!hasHeldValue || isUnitType(t)) {
      // The value is null or undefined: no shell, nothing to validate.
    } else if (t.kind === "bool" || (t.kind === "union" && isBooleanShellType(lowerer, t))) {
      flagInit.init = ensureBool(lowerer, shellValueRef, shellRuntime.node);
    } else if (t.kind === "string") {
      // An empty string is falsy: Node takes no shell and launches the file
      // itself, so shell mode needs a non-empty path.
      flagInit.init = {
        kind: "strEq",
        negated: true,
        left: shellValueRef,
        right: strLit("", loc),
        type: BOOL,
        loc,
      };
      pathInit.init = shellValueRef;
    } else if (t.kind === "dyn") {
      // The string arm likewise needs a non-empty value; the checked text is
      // bound once so the path and the emptiness test read one conversion.
      const shellText = lowerer.declareHiddenLocal("%cpShellText", STRING);
      const textRef = varRef(shellText.id, STRING, loc);
      statements.push({
        kind: "if",
        cond: { kind: "dynTest", test: "string", value: shellValueRef, type: BOOL, loc },
        then: [
          {
            kind: "varDecl",
            localId: shellText.id,
            init: lowerer.coerceInto(shellRuntime.node, shellValueRef, STRING),
            loc,
          },
          assign(shellPath.id, textRef),
          assign(flag.id, {
            kind: "strEq",
            negated: true,
            left: textRef,
            right: strLit("", loc),
            type: BOOL,
            loc,
          }),
        ],
        else_: [
          {
            kind: "if",
            cond: { kind: "dynTest", test: "boolean", value: shellValueRef, type: BOOL, loc },
            then: [assign(flag.id, lowerer.coerceInto(shellRuntime.node, shellValueRef, BOOL))],
            else_: [
              {
                kind: "if",
                cond: {
                  kind: "dynTest",
                  test: "nullish",
                  value: shellValueRef,
                  type: BOOL,
                  loc,
                  negated: true,
                },
                then: [typeFail],
                else_: null,
                loc,
              },
            ],
            loc,
          },
        ],
        loc,
      });
    } else {
      statements.push(typeFail);
    }
    shellDeriveStep = {
      effect: {
        kind: "seqExpr",
        stmts: statements,
        result: { kind: "numLit", value: 0, type: F64, loc },
        type: F64,
        loc,
      },
    };
    shellBool = flagRef;
    shellPathRef = pathRef;
    shellAdaptArgs = (held) => {
      const fileRef = held[0]!;
      const listRef = held[1]!;
      const joined: IrExpr = {
        kind: "libCall",
        fn: "child.shellCommand",
        args: [fileRef, listRef],
        type: STRING,
        loc,
      };
      return [
        { kind: "ternary", cond: flagRef, then: pathRef, else_: fileRef, type: STRING, loc },
        {
          kind: "ternary",
          cond: flagRef,
          then: {
            kind: "arrayLit",
            elems: [{ kind: "strLit", value: "-c", type: STRING, loc }, joined],
            type: arrayOf(STRING),
            loc,
          },
          else_: listRef,
          type: arrayOf(STRING),
          loc,
        },
        flagRef,
        ...held.slice(3),
      ];
    };
  }

  // The STRING form (an encoding option names a Buffer encoding) decodes
  // the capture with it and answers a string; the unencoded form answers
  // Node's Buffer and carries Buffers on a failure.
  const stringResult = encoding !== null;
  const resultType: IrType = stringResult ? STRING : BYTES_U8;
  const execCall = (hasE: IrExpr, pairs: IrExpr): IrExpr => {
    const launchArgs: IrExpr[] = [
      cmdArg,
      argvExpr,
      shellBool ?? boolLit(shell || shellEnabled, loc),
      input,
      hasInput,
      cwd,
      hasE,
      pairs,
      timeout,
      numLit(stdoutMode + (stdinInherit ? 4 : 0), loc),
      numLit(stderrMode, loc),
      ...(encoding !== null ? [encoding] : []),
    ];
    // The shell option's meaning and validation run after every option
    // member evaluates and before the launch's checks, as Node's
    // normalizeSpawnArguments does; the shell value itself keeps its own
    // member position (the binding step in optionSteps).
    const order: ChildEvalStep[] = [0, 1, ...optionSteps];
    if (shellDeriveStep !== null) {
      for (let i = 0; i < launchArgs.length; i++) if (!order.includes(i)) order.push(i);
      order.push(shellDeriveStep);
    }
    const checks = [...(stdioRefusal ?? []), ...(inputCheck === null ? [] : [inputCheck])];
    return withChildArgsCheck(
      lowerer,
      {
        kind: "libCall",
        fn: stringResult ? "cp.execSync" : "cp.execSyncBytes",
        args: launchArgs,
        type: resultType,
        loc,
      },
      shellBool !== null ? 0 : shell ? 1 : 0,
      (a) => ({ cwd: a[5], envPairs: a[7], maxBuffer: armedMaxBuffer(maxBuffer, true) }),
      loc,
      order,
      shellAdaptArgs ?? undefined,
      shellPathRef ?? undefined,
      checks.length === 0 ? undefined : checks,
    );
  };
  return execCall(hasEnv, envPairs);
}

/** The RUNTIME half of the exec-options story: a non-literal options
 * argument whose type mapped to the interned exec-options record
 * (ExecFileSyncOptionsWithStringEncoding). cwd/input/timeout read their
 * fields with the literal path's defaults on the undefined arm; the
 * stdio modes compute through interned helpers over the record. The
 * options expression re-reads per member, so only
 * side-effect-free reads qualify (the `in`-operator fold discipline) —
 * bind computed options to a const first. Null when the shape isn't the
 * exec-options record (the caller keeps its fence). */
function lowerExecSyncRuntimeOptions(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  shell: boolean,
  optsNode: ts.Expression,
  loc: SrcLoc,
): {
  input: IrExpr;
  hasInput: IrExpr;
  cwd: IrExpr;
  timeout: IrExpr;
  maxBuffer: IrExpr;
  stdoutMode: IrExpr;
  stderrMode: IrExpr;
  encoding: IrExpr;
} | null {
  const opts = lowerer.lowerExpr(optsNode);
  if (opts.type.kind !== "record") return null;
  const shapeId = opts.type.shapeId;
  const shape = lowerer.shapes.get(shapeId);
  const names = shape?.fields.map((f) => f.name).join(",");
  if (names !== "cwd,encoding,input,maxBuffer,stdio,timeout,windowsHide") return null;
  if (opts.kind !== "varRef" && opts.kind !== "recordGet" && opts.kind !== "fieldGet") {
    lowerer.noLowering(
      `${shell ? "execSync" : "execFileSync"} with a computed options argument`,
      optsNode,
      "the member reads re-read the options — bind the object to a const first",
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
  const emptyStr: IrExpr = { kind: "strLit", value: "", type: STRING, loc };
  const optsT: IrType = { kind: "record", shapeId };
  const modeCall = (fd: 1 | 2): IrExpr => ({
    kind: "call",
    callee: execStdioModeHelper(lowerer, shapeId, fieldType("stdio"), fd, loc),
    args: [opts],
    type: F64,
    loc,
  });
  void optsT;
  // input's PRESENCE rides separately (undefined = the option is absent
  // — no stdin pipe; "" pipes empty stdin): true exactly when the field
  // holds the string arm.
  const inputT = fieldType("input");
  const hasInput: IrExpr =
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
      : { kind: "boolLit", value: true, type: BOOL, loc };
  return {
    input: readOpt("input", emptyStr, STRING),
    hasInput,
    cwd: readOpt("cwd", emptyStr, STRING),
    timeout: readOpt("timeout", { kind: "numLit", value: 0, type: F64, loc }, F64),
    // An absent maxBuffer is Node's default for the sync forms.
    maxBuffer: readOpt("maxBuffer", { kind: "numLit", value: 1024 * 1024, type: F64, loc }, F64),
    stdoutMode: modeCall(1),
    stderrMode: modeCall(2),
    // The WithStringEncoding record's encoding is a required BufferEncoding
    // name: the call is the STRING form and decodes through it.
    encoding: { kind: "recordGet", obj: opts, shapeId, field: "encoding", type: STRING, loc },
  };
}

/** Interned `%cp.stdioMode.<fd>` — the runtime stdio-mode computation over
 * the exec-options record: undefined stdio keeps the defaults (stdout
 * captured, stderr captured+echoed), a single "pipe"/"ignore" string
 * applies to all three fds, an array reads its fd's entry ("pipe" when
 * the array is short — Node's default per fd). Any other runtime string
 * throws the catchable TypeError the literal path fences at compile
 * time. Any encoding the record carries decodes the capture (the runtime
 * normalizes the name; a string `input` is encoded with it too). */
function execStdioModeHelper(
  lowerer: Lowerer,
  shapeId: string,
  stdioT: IrType,
  fd: 1 | 2,
  loc: SrcLoc,
): string {
  const key = `cp.stdiomode:${shapeId}:${fd}`;
  const existing = lowerer.arrHofHelpers.get(key);
  if (existing) return existing;
  const name = keyedHelperName(lowerer, `%cp.stdioMode.${fd}`, key);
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
  // pipe/ignore → the fd's mode; anything else throws (the literal
  // path's fence, moved to runtime). fd 1: pipe=1 (capture), ignore=0.
  // fd 2: pipe=1 (capture, no echo), ignore=2; the no-stdio default is
  // 1 for stdout and 0 (capture+echo) for stderr.
  const modeStmts = (s: IrExpr): IrStmt[] => [
    {
      kind: "if",
      cond: strEq(s, "pipe"),
      then: [{ kind: "return", value: numLit(1, loc), loc }],
      else_: null,
      loc,
    },
    {
      kind: "if",
      cond: strEq(s, "ignore"),
      then: [{ kind: "return", value: numLit(fd === 1 ? 0 : 2, loc), loc }],
      else_: null,
      loc,
    },
    throwType(
      concat(
        concat(strLit('execSync stdio "', loc), s),
        strLit('" has no static lowering ("pipe" and "ignore" are the supported modes)', loc),
      ),
    ),
  ];
  const body: IrStmt[] = [];
  if (stdioT.kind !== "union")
    throw new InternalCompilerError("emitter bug: exec-options stdio is not a union");
  const uTag = lowerer.armTag(stdioT.unionId, UNDEFINED_T);
  const sTag = lowerer.armTag(stdioT.unionId, STRING);
  const aTag = lowerer.armTag(stdioT.unionId, arrayOf(STRING));
  const sd: IrExpr = { kind: "recordGet", obj: o, shapeId, field: "stdio", type: stdioT, loc };
  body.push({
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
    then: [{ kind: "return", value: numLit(fd === 1 ? 1 : 0, loc), loc }],
    else_: null,
    loc,
  });
  body.push({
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
  });
  body.push({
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
  });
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
    then: [{ kind: "return", value: numLit(1, loc), loc }],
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
