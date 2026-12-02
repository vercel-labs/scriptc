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
const LISTENERS = "%process.listeners";

function truthy(value: IrExpr, loc: SrcLoc): IrExpr {
  return { kind: "libCall", fn: "dyn.truthy", args: [value], type: BOOL, loc };
}

function memberGet(value: IrExpr, key: string, loc: SrcLoc): IrExpr {
  return { kind: "dynKeyGet", value, key: strLit(key, loc), type: DYN, loc };
}

function keyGet(value: IrExpr, key: IrExpr, loc: SrcLoc): IrExpr {
  return { kind: "dynKeyGet", value, key, type: DYN, loc };
}

function registryGlobal(lowerer: Lowerer): void {
  if (lowerer.globalsList.some((g) => g.id === REGISTRY_GLOBAL)) return;
  lowerer.globalsList.push({
    id: REGISTRY_GLOBAL,
    name: "process listener registry",
    type: DYN,
    mutable: true,
  });
  // A BOOL flag gates the first read: a checked-dynamic global starts as a
  // C-level NULL, so the helper must never read it before it stores the
  // registry.
  lowerer.globalsList.push({
    id: REGISTRY_READY,
    name: "process listener registry ready",
    type: BOOL,
    mutable: true,
  });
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

function callHelper(name: string, args: IrExpr[], loc: SrcLoc): IrExpr {
  return { kind: "call", callee: name, args, type: DYN, loc };
}

/** The statement that adds `cb` to the shadow list for `signal`. */
export function processListenerAdd(
  lowerer: Lowerer,
  signal: IrExpr,
  callback: IrExpr,
  loc: SrcLoc,
): IrStmt {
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
        { kind: "varDecl", localId: "arr", init: callHelper(arrayHelper, [sig], loc), loc },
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
  return {
    kind: "exprStmt",
    expr: {
      kind: "call",
      callee: ADD_LISTENER,
      args: [signal, lowerer.coerceToExpected(callback, DYN)],
      type: VOID,
      loc,
    },
    loc,
  };
}

/** The statement that removes the exact callback Node's removeListener
 * would remove: the first identity match, spliced out. */
export function processListenerRemove(
  lowerer: Lowerer,
  signal: IrExpr,
  callback: IrExpr,
  loc: SrcLoc,
): IrStmt {
  if (lowerer.liftedFnNamed(REMOVE_LISTENER) === undefined) {
    const arrayHelper = listenerArrayHelper(lowerer, loc);
    const sig: IrExpr = varRef("sig", STRING, loc);
    const cb: IrExpr = varRef("cb", DYN, loc);
    const arr = (): IrExpr => varRef("arr", DYN, loc);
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
        { id: "index", name: "index", type: F64, mutable: false },
      ],
      returnType: VOID,
      body: [
        { kind: "varDecl", localId: "arr", init: callHelper(arrayHelper, [sig], loc), loc },
        {
          kind: "varDecl",
          localId: "index",
          init: {
            kind: "dynCheck",
            value: {
              kind: "dynCall",
              callee: memberGet(arr(), "indexOf", loc),
              receiver: arr(),
              calleeName: "indexOf",
              args: [cb],
              type: DYN,
              loc,
            },
            type: F64,
            loc,
          },
          loc,
        },
        {
          kind: "if",
          cond: {
            kind: "bin",
            op: ">=",
            left: varRef("index", F64, loc),
            right: numLit(0, loc),
            type: BOOL,
            loc,
          },
          then: [
            {
              kind: "exprStmt",
              expr: {
                kind: "dynCall",
                callee: memberGet(arr(), "splice", loc),
                receiver: arr(),
                calleeName: "splice",
                args: [
                  { kind: "dynFrom", value: varRef("index", F64, loc), type: DYN, loc },
                  { kind: "dynFrom", value: numLit(1, loc), type: DYN, loc },
                ],
                type: DYN,
                loc,
              },
              loc,
            },
          ],
          else_: null,
          loc,
        },
      ],
      loc,
    };
    lowerer.liftedFns.push(fn);
    lowerer.shareHelper(fn);
  }
  lowerer.noteEdge(REMOVE_LISTENER);
  return {
    kind: "exprStmt",
    expr: {
      kind: "call",
      callee: REMOVE_LISTENER,
      args: [signal, lowerer.coerceToExpected(callback, DYN)],
      type: VOID,
      loc,
    },
    loc,
  };
}

/** `process.listeners(event)`: a fresh array of the shadow's callbacks. */
export function processListenersValue(lowerer: Lowerer, event: IrExpr, loc: SrcLoc): IrExpr {
  if (lowerer.liftedFnNamed(LISTENERS) === undefined) {
    const arrayHelper = listenerArrayHelper(lowerer, loc);
    const ev: IrExpr = varRef("event", STRING, loc);
    const arr = (): IrExpr => varRef("arr", DYN, loc);
    const fn: IrFunction = {
      name: LISTENERS,
      params: [{ localId: "event", name: "event", type: STRING }],
      locals: [
        { id: "event", name: "event", type: STRING, mutable: false },
        { id: "arr", name: "arr", type: DYN, mutable: false },
      ],
      returnType: DYN,
      body: [
        { kind: "varDecl", localId: "arr", init: callHelper(arrayHelper, [ev], loc), loc },
        {
          kind: "return",
          value: {
            kind: "dynCall",
            callee: memberGet(arr(), "slice", loc),
            receiver: arr(),
            calleeName: "slice",
            args: [],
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
  lowerer.noteEdge(LISTENERS);
  return {
    kind: "call",
    callee: LISTENERS,
    args: [event],
    type: DYN,
    loc,
  };
}

/** The unit value a discarded registration statement yields. */
export function processRegistrationUnit(loc: SrcLoc): IrExpr {
  return dynUndefinedExpr(loc);
}
