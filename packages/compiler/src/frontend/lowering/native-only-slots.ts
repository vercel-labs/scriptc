import { nodeThrowExpr, varRef } from "../../ir/build.js";
import {
  BOOL,
  DYN,
  canDynCheckTo,
  typeEquals,
  type IrExpr,
  type IrStmt,
  type IrType,
  type SrcLoc,
} from "../../ir/ir.js";
import { funcTypeFromParamShapes, type ParamShape } from "./call-signatures.js";
import { classPrototypeData } from "./class-prototypes.js";
import type { ClassInfo } from "./lower-classes.js";
import type { Lowerer } from "./lowerer.js";

/* A method whose signature has no checked-dynamic form (a parameter or a
 * result of a record type that declares an accessor) cannot be the function
 * its prototype slot holds. The slot still exists in JavaScript: it stops the
 * lookup at the class that declares the method, and a write, a delete or a
 * copy of it is visible to every later call. So the slot holds a function of
 * its own that stands for the method. A typed call, a `super` call and a
 * typed read look the slot up as Node does, compare what they find with the
 * functions that stand for the methods the lookup can reach, and use the
 * compiled method of the one it is. Only an untyped call runs the function
 * itself, which throws.
 *
 * A method whose signature converts but whose result does not convert back
 * from an untyped value keeps its own function in the slot. Its typed calls
 * take the same comparison, because the dynamic call has no typed result. */

/** The function that stands in the prototype slot for `compiled`, the value
 * of `method` as `info` declares it; null for a value that is not a compiled
 * method's. */
export function nativeOnlySlotValue(
  lowerer: Lowerer,
  info: ClassInfo,
  method: string,
  compiled: IrExpr,
  loc: SrcLoc,
): IrExpr | null {
  if (compiled.kind !== "closure" || compiled.type.kind !== "func") return null;
  const name = `%method.slot:${info.def.name}.${method}`;
  if (!lowerer.liftedFnNamed(name)) {
    const label = `${info.def.jsName ?? info.def.name}.${method}`;
    lowerer.liftedFns.push({
      name,
      params: [],
      returnType: DYN,
      locals: [],
      body: [
        {
          kind: "return",
          value: nodeThrowExpr(
            1,
            "",
            `calling '${label}' through an untyped value is not supported yet: its signature has no checked-dynamic form [SC1090]`,
            DYN,
            loc,
          ),
          loc,
        },
      ],
      loc,
    });
    const jsName = lowerer.objectMethodNames.get(compiled.fnName);
    if (jsName !== undefined) lowerer.objectMethodNames.set(name, jsName);
  }
  const { params, restAbi } = compiled.type;
  return lowerer.coerceToExpected(
    {
      kind: "closure",
      fnName: name,
      captures: [],
      length: compiled.length ?? params.length - (restAbi === "typed" ? 1 : 0),
      type: funcTypeFromParamShapes([], DYN),
      loc,
    },
    DYN,
  );
}

/** A class that declares a method, and the global that holds the function its
 * prototype slot started with. */
export interface NativeOnlySlot {
  owner: ClassInfo;
  originalId: string;
}

/** The slots a lookup of `method` can reach whose method a typed call runs
 * natively: those of `start` and the classes above it and, for a
 * receiver that may be an instance of a subclass, of the classes below. The
 * nearest classes come first. */
export function nativeOnlySlots(
  lowerer: Lowerer,
  start: ClassInfo,
  method: string,
  below: boolean,
  loc: SrcLoc,
): NativeOnlySlot[] {
  const slots: NativeOnlySlot[] = [];
  const add = (owner: ClassInfo): void => {
    const sig = owner.methods.get(method);
    if (!sig || sig.abstract) return;
    if (
      lowerer.dynConvertible(funcTypeFromParamShapes(sig.params, sig.ret)) &&
      (sig.ret.kind === "void" ||
        canDynCheckTo(
          sig.ret,
          (id) => lowerer.shapes.get(id),
          (id) => lowerer.unions.get(id),
        ))
    )
      return;
    // Builds the class's prototype data, which fills its slots.
    classPrototypeData(lowerer, owner, loc);
    const originalId = owner.nativeOnlySlots?.get(method) ?? owner.prototypeOriginals?.get(method);
    if (originalId !== undefined) slots.push({ owner, originalId });
  };
  for (let current: ClassInfo | null = start; current; current = current.base) add(current);
  const visit = (info: ClassInfo): void => {
    for (const child of info.subclasses) {
      add(child);
      visit(child);
    }
  };
  if (below) visit(start);
  return slots;
}

/** Whether `found`, what a lookup answered, is the function `slot` started
 * with. A subclass's method runs only on its instances. */
export function holdsNativeOnlySlot(
  lowerer: Lowerer,
  found: IrExpr,
  slot: NativeOnlySlot,
  receiver: IrExpr,
  loc: SrcLoc,
): IrExpr {
  const same: IrExpr = {
    kind: "libCall",
    fn: "dyn.sameValue",
    args: [found, varRef(slot.originalId, DYN, loc)],
    type: BOOL,
    loc,
  };
  if (receiver.type.kind !== "object") return same;
  const owner = slot.owner.def.name;
  if (receiver.type.className === owner || lowerer.isSubclassOf(receiver.type.className, owner))
    return same;
  return {
    kind: "logical",
    op: "&&",
    left: same,
    right: { kind: "instanceOf", value: receiver, className: owner, type: BOOL, loc },
    type: BOOL,
    loc,
  };
}

/** The direct call of `slot`'s method on `receiver` with `args`, lowered for
 * the signature `sig` the call was checked against; null when the class
 * declares another one. */
export function nativeOnlyCall(
  lowerer: Lowerer,
  slot: NativeOnlySlot,
  method: string,
  receiver: IrExpr,
  args: IrExpr[],
  sig: { params: ParamShape[]; ret: IrType },
  loc: SrcLoc,
): IrExpr | null {
  const own = slot.owner.methods.get(method);
  if (!own || receiver.type.kind !== "object") return null;
  const shape = (params: ParamShape[]): IrType => funcTypeFromParamShapes(params, DYN);
  if (!typeEquals(shape(own.params), shape(sig.params))) return null;
  const owner = slot.owner.def.name;
  const above =
    receiver.type.className === owner || lowerer.isSubclassOf(receiver.type.className, owner);
  const self: IrExpr = above
    ? lowerer.upcastTo(receiver, owner)
    : { kind: "downcast", value: receiver, type: { kind: "object", className: owner }, loc };
  const callee = `%${owner}.${method}`;
  const call = lowerer.coerceToExpected(
    { kind: "call", callee, args: [self, ...args], type: own.ret, loc },
    sig.ret,
  );
  if (!typeEquals(call.type, sig.ret)) return null;
  lowerer.noteEdge(callee);
  return call;
}

/** `dynamic`, the result of calling a function the program put in the slot,
 * as the declared result type. A type with no checked-dynamic form has no
 * conversion: the call runs and its result is refused. */
export function replacementResult(
  lowerer: Lowerer,
  dynamic: IrExpr,
  type: IrType,
  calleeName: string,
  loc: SrcLoc,
): IrExpr {
  if (type.kind === "void") return dynamic;
  const converted = lowerer.coerceToExpected(dynamic, type);
  if (typeEquals(converted.type, type)) return converted;
  return {
    kind: "seqExpr",
    stmts: [{ kind: "exprStmt", expr: dynamic, loc }],
    result: nodeThrowExpr(
      1,
      "",
      `the result of a replaced '${calleeName}' is not supported yet: '${lowerer.fmt(type)}' has no checked-dynamic form [SC1090]`,
      type,
      loc,
    ),
    type,
    loc,
  };
}

/** Evaluates `args` once, in order, for the arms of a call that only one of
 * them runs. */
export function stagedArguments(
  lowerer: Lowerer,
  args: readonly IrExpr[],
  loc: SrcLoc,
): { stmts: IrStmt[]; refs: () => IrExpr[] } {
  const locals = args.map((arg) => lowerer.declareHiddenLocal("%methodArgument", arg.type));
  return {
    stmts: args.map((init, i) => ({ kind: "varDecl", localId: locals[i]!.id, init, loc })),
    refs: () => locals.map((local) => varRef(local.id, local.type, loc)),
  };
}
