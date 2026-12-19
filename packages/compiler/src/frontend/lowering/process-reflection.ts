/* process.listeners(event), the reflection side of process.on.
 *
 * The runtime registers signal listeners in its own C registries, which no
 * compiled program can read back. A program that asks what listeners exist
 * (signal-exit compares `process.listeners(sig).length` with its own count
 * to decide whether it is the last handler) needs the list. Every
 * registration goes through this compiler's process.on lowering, so the
 * same lowering keeps a checked-dynamic shadow: one array per signal name,
 * in registration order, with off/removeListener removing by identity.
 * `process.listeners(event)` answers a fresh array (Array.prototype.slice),
 * exactly Node's copy. Listeners registered by an island or by the runtime
 * itself are not in the shadow.
 *
 * A `once` listener leaves the runtime registry when it fires, on a signal
 * delivery and on process.emit alike. The shadow keeps such a listener as a
 * record — the listener, the wrapper registered with the runtime, and an
 * id — and the wrapper removes the record before it calls the listener, so
 * the shadow never retains a listener that has fired. The record carries the
 * wrapper because a later off(signal, listener) has to remove the native
 * registration, which holds the wrapper rather than the listener.
 *
 * The shadow exists only where a program registers a signal listener or
 * reads process.listeners: the helpers are lifted on first use, and no
 * other program pays for them. */
import {
  type IrExpr,
  type IrFunction,
  type IrStmt,
  BOOL,
  DYN,
  F64,
  STRING,
  VOID,
  type SrcLoc,
} from "../../ir/ir.js";
import { dynUndefinedExpr, numLit, strLit, varRef } from "../../ir/build.js";
import type { Lowerer } from "./lowerer.js";

const REGISTRY_GLOBAL = "%g.processListeners";
const REGISTRY_READY = "%g.processListenersReady";
const LISTENER_ARRAY = "%process.listenerArray";
const ADD_LISTENER = "%process.addListener";
const REMOVE_LISTENER = "%process.removeListener";
const REMOVE_ONCE = "%process.removeOnce";
const LISTENERS = "%process.listeners";
const ONCE_LISTENER = "%process.onceListener";

function truthy(value: IrExpr, loc: SrcLoc): IrExpr {
  return { kind: "libCall", fn: "dyn.truthy", args: [value], type: BOOL, loc };
}

function sameValue(left: IrExpr, right: IrExpr, loc: SrcLoc): IrExpr {
  return { kind: "libCall", fn: "dyn.sameValue", args: [left, right], type: BOOL, loc };
}

function isUndefined(value: IrExpr, loc: SrcLoc): IrExpr {
  return { kind: "dynTest", test: "undefined", value, type: BOOL, loc };
}

function memberGet(value: IrExpr, key: string, loc: SrcLoc): IrExpr {
  return { kind: "dynKeyGet", value, key: strLit(key, loc), type: DYN, loc };
}

function keyGet(value: IrExpr, key: IrExpr, loc: SrcLoc): IrExpr {
  return { kind: "dynKeyGet", value, key, type: DYN, loc };
}

function arrAt(arr: IrExpr, index: IrExpr, loc: SrcLoc): IrExpr {
  return { kind: "libCall", fn: "dyn.arrAt", args: [arr, index], type: DYN, loc };
}

function arrLen(arr: IrExpr, loc: SrcLoc): IrExpr {
  return { kind: "libCall", fn: "dyn.arrLen", args: [arr], type: F64, loc };
}

function num(value: number, loc: SrcLoc): IrExpr {
  return numLit(value, loc);
}

function registryGlobal(lowerer: Lowerer): void {
  const want = (id: string, name: string, type: "dyn" | "bool" | "f64"): void => {
    if (lowerer.globalsList.some((g) => g.id === id)) return;
    lowerer.globalsList.push({
      id,
      name,
      type: type === "dyn" ? DYN : type === "bool" ? BOOL : F64,
      mutable: true,
    });
  };
  want(REGISTRY_GLOBAL, "process listener registry", "dyn");
  // A BOOL flag gates the first read: a checked-dynamic global starts as a
  // C-level NULL, so the helper must never read it before it stores the
  // registry.
  want(REGISTRY_READY, "process listener registry ready", "bool");
}

/** The lifted helper that answers the shadow array for a signal name,
 * creating the registry and the per-signal array on first use. */
function listenerArrayHelper(lowerer: Lowerer, loc: SrcLoc): string {
  if (lowerer.liftedFnNamed(LISTENER_ARRAY) === undefined) {
    registryGlobal(lowerer);
    const sig: IrExpr = varRef("sig", STRING, loc);
    const reg = (): IrExpr => varRef("reg", DYN, loc);
    const arr = (): IrExpr => varRef("arr", DYN, loc);
    const body: IrStmt[] = [
      {
        kind: "if",
        cond: varRef(REGISTRY_READY, BOOL, loc),
        then: [],
        else_: [
          {
            kind: "assign",
            localId: REGISTRY_GLOBAL,
            value: { kind: "dynObjLit", type: DYN, loc },
            loc,
          },
          {
            kind: "assign",
            localId: REGISTRY_READY,
            value: { kind: "boolLit", value: true, type: BOOL, loc },
            loc,
          },
        ],
        loc,
      },
      { kind: "varDecl", localId: "reg", init: varRef(REGISTRY_GLOBAL, DYN, loc), loc },
      { kind: "varDecl", localId: "arr", init: keyGet(reg(), sig, loc), loc },
      {
        kind: "if",
        cond: truthy(arr(), loc),
        then: [],
        else_: [
          {
            kind: "assign",
            localId: "arr",
            value: { kind: "dynArrLit", elems: [], type: DYN, loc },
            loc,
          },
          {
            kind: "exprStmt",
            expr: { kind: "libCall", fn: "dyn.keySet", args: [reg(), sig, arr()], type: VOID, loc },
            loc,
          },
        ],
        loc,
      },
      { kind: "return", value: arr(), loc },
    ];
    const fn: IrFunction = {
      name: LISTENER_ARRAY,
      params: [{ localId: "sig", name: "sig", type: STRING }],
      locals: [
        { id: "sig", name: "sig", type: STRING, mutable: false },
        { id: "reg", name: "reg", type: DYN, mutable: true },
        { id: "arr", name: "arr", type: DYN, mutable: true },
      ],
      returnType: DYN,
      body,
      loc,
    };
    lowerer.liftedFns.push(fn);
    lowerer.shareHelper(fn);
  }
  lowerer.noteEdge(LISTENER_ARRAY);
  return LISTENER_ARRAY;
}

function callHelper(name: string, args: IrExpr[], type: IrExpr["type"], loc: SrcLoc): IrExpr {
  return { kind: "call", callee: name, args, type, loc };
}

/** The lifted helper that appends a value to the shadow list for a signal
 * (a listener, or a once record). */
function addListenerHelper(lowerer: Lowerer, loc: SrcLoc): string {
  if (lowerer.liftedFnNamed(ADD_LISTENER) === undefined) {
    const arrayHelper = listenerArrayHelper(lowerer, loc);
    const sig: IrExpr = varRef("sig", STRING, loc);
    const cb: IrExpr = varRef("cb", DYN, loc);
    const arr = (): IrExpr => varRef("arr", DYN, loc);
    const push = (): IrExpr => varRef("push", DYN, loc);
    const fn: IrFunction = {
      name: ADD_LISTENER,
      params: [
        { localId: "sig", name: "sig", type: STRING },
        { localId: "cb", name: "cb", type: DYN },
      ],
      locals: [
        { id: "sig", name: "sig", type: STRING, mutable: false },
        { id: "cb", name: "cb", type: DYN, mutable: false },
        { id: "arr", name: "arr", type: DYN, mutable: false },
        { id: "push", name: "push", type: DYN, mutable: false },
      ],
      returnType: VOID,
      body: [
        { kind: "varDecl", localId: "arr", init: callHelper(arrayHelper, [sig], DYN, loc), loc },
        { kind: "varDecl", localId: "push", init: memberGet(arr(), "push", loc), loc },
        {
          kind: "exprStmt",
          expr: {
            kind: "dynCall",
            callee: push(),
            receiver: arr(),
            calleeName: "push",
            args: [cb],
            type: DYN,
            loc,
          },
          loc,
        },
      ],
      loc,
    };
    lowerer.liftedFns.push(fn);
    lowerer.shareHelper(fn);
  }
  lowerer.noteEdge(ADD_LISTENER);
  return ADD_LISTENER;
}

/** The statement that adds `cb` to the shadow list for `signal`. */
export function processListenerAdd(
  lowerer: Lowerer,
  signal: IrExpr,
  callback: IrExpr,
  loc: SrcLoc,
): IrStmt {
  const helper = addListenerHelper(lowerer, loc);
  return {
    kind: "exprStmt",
    expr: {
      kind: "call",
      callee: helper,
      args: [signal, lowerer.coerceToExpected(callback, DYN)],
      type: VOID,
      loc,
    },
    loc,
  };
}

/** The lifted helper a once listener's wrapper calls when it fires: the
 * record it wraps is spliced out, so the shadow never keeps a listener the
 * runtime already unregistered. A plain `on` registration of the same
 * callback is left alone (it has no `listener` member). */
function removeOnceHelper(lowerer: Lowerer, loc: SrcLoc): string {
  if (lowerer.liftedFnNamed(REMOVE_ONCE) === undefined) {
    const arrayHelper = listenerArrayHelper(lowerer, loc);
    const sig: IrExpr = varRef("sig", STRING, loc);
    const cb: IrExpr = varRef("cb", DYN, loc);
    const arr = (): IrExpr => varRef("arr", DYN, loc);
    const i = (): IrExpr => varRef("i", F64, loc);
    const n = (): IrExpr => varRef("n", F64, loc);
    const fn: IrFunction = {
      name: REMOVE_ONCE,
      params: [
        { localId: "sig", name: "sig", type: STRING },
        { localId: "cb", name: "cb", type: DYN },
      ],
      locals: [
        { id: "sig", name: "sig", type: STRING, mutable: false },
        { id: "cb", name: "cb", type: DYN, mutable: false },
        { id: "arr", name: "arr", type: DYN, mutable: false },
        { id: "i", name: "i", type: F64, mutable: true },
        { id: "n", name: "n", type: F64, mutable: true },
        { id: "removed", name: "removed", type: DYN, mutable: true },
      ],
      returnType: VOID,
      body: [
        { kind: "varDecl", localId: "arr", init: callHelper(arrayHelper, [sig], DYN, loc), loc },
        { kind: "varDecl", localId: "n", init: arrLen(arr(), loc), loc },
        { kind: "varDecl", localId: "i", init: num(0, loc), loc },
        {
          kind: "while",
          cond: { kind: "bin", op: "<", left: i(), right: n(), type: BOOL, loc },
          body: [
            {
              kind: "if",
              cond: sameValue(memberGet(arrAt(arr(), i(), loc), "listener", loc), cb, loc),
              then: [
                {
                  kind: "exprStmt",
                  expr: {
                    kind: "dynCall",
                    callee: memberGet(arr(), "splice", loc),
                    receiver: arr(),
                    calleeName: "splice",
                    args: [
                      { kind: "dynFrom", value: i(), type: DYN, loc },
                      { kind: "dynFrom", value: num(1, loc), type: DYN, loc },
                    ],
                    type: DYN,
                    loc,
                  },
                  loc,
                },
                { kind: "assign", localId: "i", value: n(), loc },
              ],
              else_: [
                {
                  kind: "assign",
                  localId: "i",
                  value: { kind: "bin", op: "+", left: i(), right: num(1, loc), type: F64, loc },
                  loc,
                },
              ],
              loc,
            },
          ],
          loc,
        },
      ],
      loc,
    };
    lowerer.liftedFns.push(fn);
    lowerer.shareHelper(fn);
  }
  lowerer.noteEdge(REMOVE_ONCE);
  return REMOVE_ONCE;
}

/** The lifted helper an off/removeListener call uses: the shadow entry the
 * callback names, spliced out — the once record's wrapper when the entry is
 * one, so the native registration it names is the one removed. Answers the
 * callback itself when the shadow has no entry, which is what the native
 * removal should be asked for then. */
function removeListenerHelper(lowerer: Lowerer, loc: SrcLoc): string {
  if (lowerer.liftedFnNamed(REMOVE_LISTENER) === undefined) {
    const arrayHelper = listenerArrayHelper(lowerer, loc);
    const sig: IrExpr = varRef("sig", STRING, loc);
    const cb: IrExpr = varRef("cb", DYN, loc);
    const arr = (): IrExpr => varRef("arr", DYN, loc);
    const i = (): IrExpr => varRef("i", F64, loc);
    const n = (): IrExpr => varRef("n", F64, loc);
    const found = (): IrExpr => varRef("found", F64, loc);
    const target = (): IrExpr => varRef("target", DYN, loc);
    const at = (index: IrExpr): IrExpr => ({
      kind: "dynFrom",
      value: index,
      type: DYN,
      loc,
    });
    const fn: IrFunction = {
      name: REMOVE_LISTENER,
      params: [
        { localId: "sig", name: "sig", type: STRING },
        { localId: "cb", name: "cb", type: DYN },
      ],
      locals: [
        { id: "sig", name: "sig", type: STRING, mutable: false },
        { id: "cb", name: "cb", type: DYN, mutable: false },
        { id: "arr", name: "arr", type: DYN, mutable: false },
        { id: "i", name: "i", type: F64, mutable: true },
        { id: "n", name: "n", type: F64, mutable: true },
        { id: "found", name: "found", type: F64, mutable: true },
        { id: "matched", name: "matched", type: DYN, mutable: true },
        { id: "target", name: "target", type: DYN, mutable: true },
        { id: "removed", name: "removed", type: DYN, mutable: true },
      ],
      returnType: VOID,
      body: [
        { kind: "varDecl", localId: "arr", init: callHelper(arrayHelper, [sig], DYN, loc), loc },
        { kind: "varDecl", localId: "n", init: arrLen(arr(), loc), loc },
        // Node removes the MOST RECENTLY added matching listener, so the scan
        // runs from the end of the shadow.
        {
          kind: "varDecl",
          localId: "i",
          init: { kind: "bin", op: "-", left: n(), right: num(1, loc), type: F64, loc },
          loc,
        },
        { kind: "varDecl", localId: "found", init: num(-1, loc), loc },
        {
          kind: "while",
          cond: { kind: "bin", op: ">=", left: i(), right: num(0, loc), type: BOOL, loc },
          body: [
            {
              kind: "if",
              cond: {
                kind: "logical",
                op: "||",
                left: sameValue(arrAt(arr(), i(), loc), cb, loc),
                right: sameValue(memberGet(arrAt(arr(), i(), loc), "listener", loc), cb, loc),
                type: BOOL,
                loc,
              },
              then: [
                { kind: "assign", localId: "found", value: i(), loc },
                { kind: "assign", localId: "i", value: num(-1, loc), loc },
              ],
              else_: [
                {
                  kind: "assign",
                  localId: "i",
                  value: { kind: "bin", op: "-", left: i(), right: num(1, loc), type: F64, loc },
                  loc,
                },
              ],
              loc,
            },
          ],
          loc,
        },
        {
          kind: "if",
          cond: { kind: "bin", op: ">=", left: found(), right: num(0, loc), type: BOOL, loc },
          then: [
            {
              // The wrapper a once record names, read BEFORE the splice
              // releases the record that holds it.
              kind: "varDecl",
              localId: "target",
              init: memberGet(arrAt(arr(), found(), loc), "wrapper", loc),
              loc,
            },
            {
              kind: "exprStmt",
              expr: {
                kind: "dynCall",
                callee: memberGet(arr(), "splice", loc),
                receiver: arr(),
                calleeName: "splice",
                args: [at(found()), at(num(1, loc))],
                type: DYN,
                loc,
              },
              loc,
            },
            {
              kind: "if",
              cond: {
                kind: "dynTest",
                test: "undefined",
                value: target(),
                type: BOOL,
                loc,
              },
              then: [
                {
                  kind: "exprStmt",
                  expr: {
                    kind: "libCall",
                    fn: "process.offSignal",
                    args: [sig, cb],
                    type: VOID,
                    loc,
                  },
                  loc,
                },
              ],
              else_: [
                {
                  kind: "exprStmt",
                  expr: {
                    kind: "libCall",
                    fn: "process.offSignal",
                    args: [sig, target()],
                    type: VOID,
                    loc,
                  },
                  loc,
                },
              ],
              loc,
            },
          ],
          else_: [
            {
              kind: "exprStmt",
              expr: {
                kind: "libCall",
                fn: "process.offSignal",
                args: [sig, cb],
                type: VOID,
                loc,
              },
              loc,
            },
          ],
          loc,
        },
      ],
      loc,
    };
    lowerer.liftedFns.push(fn);
    lowerer.shareHelper(fn);
  }
  lowerer.noteEdge(REMOVE_LISTENER);
  return REMOVE_LISTENER;
}

/** `process.off(signal, cb)` / `removeListener`: removes the callback's
 * shadow entry and asks the runtime to remove its own registration — the
 * callback itself, or the wrapper a once record names. */
export function processListenerRemove(
  lowerer: Lowerer,
  signal: IrExpr,
  callback: IrExpr,
  loc: SrcLoc,
): IrExpr {
  const helper = removeListenerHelper(lowerer, loc);
  return callHelper(helper, [signal, lowerer.coerceToExpected(callback, DYN)], VOID, loc);
}

/** `process.once(signal, cb)`: the wrapper the runtime registers, whose
 * first (and only) call drops the shadow record and then calls `cb` with
 * the arguments the delivery carried. */
export function processOnceListener(
  lowerer: Lowerer,
  signal: IrExpr,
  callback: IrExpr,
  loc: SrcLoc,
): IrExpr {
  if (lowerer.liftedFnNamed(ONCE_LISTENER) === undefined) {
    registryGlobal(lowerer);
    const removeOnce = removeOnceHelper(lowerer, loc);
    const impl = `${ONCE_LISTENER}.impl`;
    const implT: IrExpr["type"] = { kind: "func", params: [], ret: DYN, rest: true };
    const sig: IrExpr = varRef("sig", STRING, loc);
    const cb: IrExpr = varRef("cb", DYN, loc);
    lowerer.liftedFns.push({
      name: impl,
      params: [{ localId: "args", name: "args", type: DYN }],
      returnType: DYN,
      captures: [
        { localId: "sig", name: "sig", type: STRING },
        { localId: "cb", name: "cb", type: DYN },
      ],
      locals: [
        { id: "sig", name: "sig", type: STRING, mutable: false, boxed: true },
        { id: "cb", name: "cb", type: DYN, mutable: false, boxed: true },
        { id: "args", name: "args", type: DYN, mutable: false },
      ],
      body: [
        {
          kind: "exprStmt",
          expr: callHelper(removeOnce, [sig, cb], VOID, loc),
          loc,
        },
        {
          kind: "return",
          value: {
            kind: "dynCall",
            callee: cb,
            calleeName: "a once listener",
            args: [varRef("args", DYN, loc)],
            spreads: [{ arg: 0, what: "a once listener's arguments" }],
            type: DYN,
            loc,
          },
          loc,
        },
      ],
      loc,
    });
    const factoryFn: IrFunction = {
      name: ONCE_LISTENER,
      params: [
        { localId: "sig", name: "sig", type: STRING },
        { localId: "cb", name: "cb", type: DYN },
      ],
      returnType: DYN,
      locals: [
        { id: "sig", name: "sig", type: STRING, mutable: false, boxed: true },
        { id: "cb", name: "cb", type: DYN, mutable: false, boxed: true },
      ],
      body: [
        {
          kind: "return",
          value: {
            kind: "dynFrom",
            value: {
              kind: "closure",
              fnName: impl,
              captures: ["sig", "cb"],
              type: implT,
              loc,
            },
            type: DYN,
            loc,
          },
          loc,
        },
      ],
      loc,
    };
    lowerer.liftedFns.push(factoryFn);
    lowerer.shareHelper(factoryFn);
  }
  lowerer.noteEdge(ONCE_LISTENER);
  return callHelper(ONCE_LISTENER, [signal, lowerer.coerceToExpected(callback, DYN)], DYN, loc);
}

/** The statement that records a once registration: the listener, and the
 * wrapper the runtime unregisters when it fires. The wrapper removes the
 * record itself before it calls the listener. */
export function processOnceRecord(
  lowerer: Lowerer,
  signal: IrExpr,
  wrapper: IrExpr,
  callback: IrExpr,
  loc: SrcLoc,
): IrStmt {
  const helper = addListenerHelper(lowerer, loc);
  return {
    kind: "exprStmt",
    expr: {
      kind: "call",
      callee: helper,
      args: [
        signal,
        {
          kind: "dynObjLit",
          fields: [
            { key: strLit("listener", loc), value: lowerer.coerceToExpected(callback, DYN) },
            { key: strLit("wrapper", loc), value: wrapper },
          ],
          type: DYN,
          loc,
        },
      ],
      type: VOID,
      loc,
    },
    loc,
  };
}

/** `process.listeners(event)`: a fresh array of the shadow's callbacks —
 * the listener a once record wraps, as Node's own reflection answers. */
export function processListenersValue(lowerer: Lowerer, event: IrExpr, loc: SrcLoc): IrExpr {
  if (lowerer.liftedFnNamed(LISTENERS) === undefined) {
    const arrayHelper = listenerArrayHelper(lowerer, loc);
    const ev: IrExpr = varRef("event", STRING, loc);
    const arr = (): IrExpr => varRef("arr", DYN, loc);
    const out = (): IrExpr => varRef("out", DYN, loc);
    const i = (): IrExpr => varRef("i", F64, loc);
    const n = (): IrExpr => varRef("n", F64, loc);
    const element = (): IrExpr => arrAt(arr(), i(), loc);
    const push = (value: IrExpr): IrStmt => ({
      kind: "exprStmt",
      expr: {
        kind: "libCall",
        fn: "dyn.packPush",
        args: [out(), value],
        type: VOID,
        loc,
      },
      loc,
    });
    const fn: IrFunction = {
      name: LISTENERS,
      params: [{ localId: "event", name: "event", type: STRING }],
      locals: [
        { id: "event", name: "event", type: STRING, mutable: false },
        { id: "arr", name: "arr", type: DYN, mutable: false },
        { id: "out", name: "out", type: DYN, mutable: true },
        { id: "i", name: "i", type: F64, mutable: true },
        { id: "n", name: "n", type: F64, mutable: true },
      ],
      returnType: DYN,
      body: [
        { kind: "varDecl", localId: "arr", init: callHelper(arrayHelper, [ev], DYN, loc), loc },
        {
          kind: "varDecl",
          localId: "out",
          init: { kind: "dynArrLit", elems: [], type: DYN, loc },
          loc,
        },
        { kind: "varDecl", localId: "n", init: arrLen(arr(), loc), loc },
        { kind: "varDecl", localId: "i", init: num(0, loc), loc },
        {
          kind: "while",
          cond: { kind: "bin", op: "<", left: i(), right: n(), type: BOOL, loc },
          body: [
            // Each element is read inline: a per-iteration assignment to a
            // checked-dynamic local would retain the element a second time.
            {
              kind: "if",
              cond: isUndefined(memberGet(element(), "listener", loc), loc),
              then: [push(element())],
              else_: [push(memberGet(element(), "listener", loc))],
              loc,
            },
            {
              kind: "assign",
              localId: "i",
              value: { kind: "bin", op: "+", left: i(), right: num(1, loc), type: F64, loc },
              loc,
            },
          ],
          loc,
        },
        { kind: "return", value: out(), loc },
      ],
      loc,
    };
    lowerer.liftedFns.push(fn);
    lowerer.shareHelper(fn);
  }
  lowerer.noteEdge(LISTENERS);
  return callHelper(LISTENERS, [event], DYN, loc);
}

/** The unit value a discarded registration statement yields. */
export function processRegistrationUnit(loc: SrcLoc): IrExpr {
  return dynUndefinedExpr(loc);
}
