import { classMembershipIntervals } from "./classes.js";
import {
  emitCaughtInstanceof,
  emitCaughtNarrowGuard,
  emitUnionNarrowGuard,
} from "./narrow-guards.js";
import { borrowableInputs, emitBorrowedInput, emitBorrowedInputs } from "./borrowed-inputs.js";
import { preservesDynTest } from "./checked-value-lifetimes.js";
import { typedRefConstructor } from "./shapes.js";
import { bindLiveArrayOps } from "./expr-stream-bridges.js";
/* Focused LLVM expression emission extracted from emitter.ts. */
import { InternalCompilerError } from "../../errors.js";
import { emitNullableIsTag, emitNullablePresent } from "./union-repr.js";
import { isPointerIdentityArm } from "./nullable-unions.js";
import { streamTypedRefEligible } from "../../ir/analysis.js";
import {
  DYN,
  type IrExpr,
  type IrType,
  isDynTypedRefType,
  textCodecRecordClass,
  isRefCounted,
  isUnitType,
  typeEquals,
  typeKey,
  VOID,
} from "../../ir/ir.js";
import { llvmCommentText, BYTES_ELEM_NUM, closureIdentityEqual } from "./common.js";
import { DYN_KIND } from "./dyn.js";
import { elemAccess, releaseSym, vAdapters } from "./shapes.js";
import { JS_BITS, JS_TAGS } from "./jsval-encoding.js";
import { LlvmUnsupportedError } from "./unsupported.js";
import type { LlvmEmitterContext, ExprOf, LlValue } from "./expr-context.js";
import { emitUnionWiden } from "./expr-records.js";
import { emitJsIcLiteralMember, emitJsIcMethod, jsIcMethods } from "./js-ic.js";
import { jsImmediates } from "./jsval.js";
import { jsIcLiteralKey } from "../../ir/js-ic.js";
import {
  ARRAY_PROTOTYPE_MEMBER_NAMES,
  DYN_BUFFER_METHODS,
  isProtoKeyLiteral,
} from "../../ir/runtime-features.js";

export function emitDynamicExpr(
  host: LlvmEmitterContext,
  e: ExprOf<
    | "dynFrom"
    | "dynCall"
    | "dynInvoke"
    | "dynArrLit"
    | "dynObjLit"
    | "unionWrap"
    | "unionNarrow"
    | "unionDisc"
    | "unionKeyGet"
    | "unionIsTag"
    | "dynKeyGet"
    | "dynHasKey"
    | "dynScalarEq"
    | "dynTest"
    | "unionEq"
    | "unionFuncEq"
    | "caughtTest"
    | "caughtCheck"
    | "caughtNarrow"
    | "caughtToDyn"
  >,
  discarded = false,
): LlValue {
  const B = host.B;
  switch (e.kind) {
    case "dynFrom": {
      // Static value → fresh dyn tree (+1) through the interned per-type
      // converter; the operand stays borrowed (frame-released as usual).
      // Bare unit literals (an `undefined`/`null` stored under an
      // `unknown` index signature, a hoisted `var`'s initial value) are the
      // dyn unit values directly. Both are immortal runtime nodes (rc ==
      // SIZE_MAX), so the value needs no retain and its temp no release.
      // scr_dyn_undefined() only returns the address of its static node, so
      // the call is `memory(none)`: LLVM merges the calls of one function
      // (a function with many hoisted `var`s makes one per binding).
      if (e.value.kind === "unitLit") {
        const t = B.tmp();
        if (e.value.unit === "undefined") {
          host.declare(`declare ptr @scr_dyn_undefined()`);
          B.line(`${t} = call ptr @scr_dyn_undefined() nounwind willreturn memory(none)`);
        } else {
          host.declare(`declare ptr @scr_dyn_new_null()`);
          B.line(`${t} = call ptr @scr_dyn_new_null()`);
        }
        return host.markImmortal({ name: t, type: e.type });
      }
      const v = emitBorrowedInput(host, e.value);
      const identityRef =
        isDynTypedRefType(v.type) ||
        (v.type.kind === "union" &&
          (host.unionsById.get(v.type.unionId)?.arms.some(isDynTypedRefType) ?? false));
      // Bytes already box their shared mutable storage directly. A second
      // capsule would split identity between checked and native views.
      const errorRef = v.type.kind === "object" && host.shapeHost.isErrorClass(v.type.className);
      // A TextEncoder, TextDecoder or StringDecoder record boxes as its own handle, which
      // keeps the record's identity (toDynHelper).
      const codecRef = textCodecRecordClass(v.type, (id) => host.recordsById.get(id)) !== null;
      if (!errorRef && !codecRef && ((e.liveRef && v.type.kind !== "bytes") || identityRef)) {
        if (v.type.kind === "union") {
          const adapter = host.liveDynUnionRefAdapter(v.type);
          const boxed = B.tmp();
          B.line(`${boxed} = call ptr @${adapter}(ptr ${v.name})`);
          return host.own({ name: boxed, type: e.type });
        }
        if (!streamTypedRefEligible(v.type) && !isDynTypedRefType(v.type)) {
          throw new InternalCompilerError(`llvm emitter bug: live dyn ref of ${typeKey(v.type)}`);
        }
        const key = typeKey(v.type);
        const adapter = host.liveDynRefAdapter(v.type);
        const rc = vAdapters(host.shapeHost, v.type);

        const boxed = B.tmp();
        B.line(
          `${boxed} = call ptr ${typedRefConstructor(host.shapeHost, v.type)}(ptr ${v.name}, ptr ${rc.retain}, ptr ${rc.release}, ptr ${host.cstr(key)}, ${host.sizeType} ${Buffer.byteLength(key, "utf8")}, ptr @${adapter.snapshot}, ptr ${adapter.commit})`,
        );
        for (const line of bindLiveArrayOps(host.shapeHost, adapter, boxed)) B.line(line);
        return host.own({ name: boxed, type: e.type });
      }
      if (v.type.kind === "func") {
        // A closure boxes as the checked-dynamic tree's function kind: retained closure +
        // the per-signature call thunk + the interned signature key. The
        // best-effort name rides along (null when the lowering had none). A
        // closure made here takes its name from the closure-name table at
        // compile time.
        const t = B.tmp();
        const name =
          e.fnName !== undefined
            ? e.fnName
            : e.value.kind === "closure" && e.value.adapts !== true
              ? host.closureNameOf(e.value.fnName)
              : undefined;
        if (name !== undefined) {
          const box = host.dyn.dynFuncBoxHelper(v.type);
          let nameArg = name === null ? "null" : host.cstr(name);
          if (name !== null && e.fnNameMainThreadOnly) {
            // Node's main thread wraps the function under this name; a
            // Worker hands out the unwrapped function, named "".
            host.declare(`declare zeroext i1 @scr_context_is_main()`);
            const onMain = B.tmp();
            B.line(`${onMain} = call zeroext i1 @scr_context_is_main()`);
            const chosen = B.tmp();
            B.line(`${chosen} = select i1 ${onMain}, ptr ${nameArg}, ptr ${host.cstr("")}`);
            nameArg = chosen;
          }
          B.line(`${t} = call ptr @${box}(ptr ${v.name}, ptr ${nameArg})`);
        } else B.line(`${t} = ${host.dyn.unnamedFuncBoxCall(v.type, v.name)}`);
        if (e.fnLength !== undefined) {
          host.declare(`declare void @scr_dyn_function_set_length(ptr, i32)`);
          B.line(`call void @scr_dyn_function_set_length(ptr ${t}, i32 ${e.fnLength})`);
        }
        return host.own({ name: t, type: e.type });
      }
      const conv = host.dyn.toDynHelper(v.type);
      const valTy = host.llType(v.type);
      const t = B.tmp();
      B.line(`${t} = call ptr @${conv}(${valTy} ${v.name})`);
      return host.own({ name: t, type: e.type });
    }
    case "dynCall": {
      // Calling a dyn value: args are already dyn (the lowering boxed or
      // converted them); everything is BORROWED by scr_dyn_call — the
      // boxed thunk builds its own typed copies. The callee's source
      // spelling rides along for Node's "<name> is not a function".
      const callee = emitBorrowedInput(host, e.callee);
      const receiver = e.receiver === undefined ? null : emitBorrowedInput(host, e.receiver);
      const calleeName = (): string => {
        if (e.calleeNameValue === undefined) return host.cstr(e.calleeName);
        const name = emitBorrowedInput(host, e.calleeNameValue);
        const data = B.tmp();
        B.line(`${data} = getelementptr inbounds %ScrStr, ptr ${name.name}, i32 1`);
        return data;
      };
      host.declare("declare void @scr_dyn_this_push_dyn(ptr)");
      host.declare("declare void @scr_dyn_this_pop()");
      if (e.spreads !== undefined && e.spreads.length > 0) {
        // The RUNTIME-ARITY form (`f(...args)`): one fresh dyn array
        // collects the arguments left-to-right — plain args move in
        // (push takes ownership), spread args FLATTEN (push_spread
        // retains elements in and throws V8's spread-call TypeError for
        // non-iterable dyn kinds, checked per spread — JS's
        // ArgumentListEvaluation order) — then apply calls through the
        // array's elements (borrowed, exactly scr_dyn_call).
        host.declare(`declare ptr @scr_dyn_new_arr()`);
        host.declare(`declare void @scr_dyn_arr_push(ptr, ptr)`);
        host.declare(`declare void @scr_dyn_arr_push_spread(ptr, ptr, ptr)`);
        host.declare(`declare ptr @scr_dyn_apply(ptr, ptr, ptr)`);
        const spreadAt = new Map(e.spreads.map((s) => [s.arg, s.what]));
        const pack = B.tmp();
        B.line(`${pack} = call ptr @scr_dyn_new_arr()`);
        host.own({ name: pack, type: DYN });
        e.args.forEach((a, i) => {
          const spreadWhat = spreadAt.get(i);
          const v = spreadWhat === undefined ? host.emitExpr(a) : emitBorrowedInput(host, a);
          if (spreadWhat !== undefined) {
            B.line(
              `call void @scr_dyn_arr_push_spread(ptr ${pack}, ptr ${v.name}, ptr ${host.cstr(spreadWhat)})`,
            );
            host.emitPendingCheck();
          } else {
            host.toHeap(v);
            B.line(`call void @scr_dyn_arr_push(ptr ${pack}, ptr ${v.name})`);
          }
        });
        const t = B.tmp();
        const name = calleeName();
        B.line(`call void @scr_dyn_this_push_dyn(ptr ${receiver?.name ?? "null"})`);
        B.line(`${t} = call ptr @scr_dyn_apply(ptr ${callee.name}, ptr ${pack}, ptr ${name})`);
        B.line("call void @scr_dyn_this_pop()");
        const out = host.own({ name: t, type: e.type });
        host.emitPendingCheck();
        return out;
      }
      const args = e.args.map((a) => emitBorrowedInput(host, a));
      host.declare(`declare ptr @scr_dyn_call(ptr, ptr, ${host.sizeType}, ptr)`);
      const fast = jsEntrySites(host);
      if (fast || args.some((a) => a.type.kind === "jsval")) {
        const name = calleeName();
        const t = emitJsvalArgumentsCall(
          host,
          callee.name,
          receiver?.name ?? "null",
          args,
          fast,
          (argsPtr) => {
            const r = B.tmp();
            B.line(`call void @scr_dyn_this_push_dyn(ptr ${receiver?.name ?? "null"})`);
            B.line(
              `${r} = call ptr @scr_dyn_call(ptr ${callee.name}, ptr ${argsPtr}, ${host.sizeType} ${args.length}, ptr ${name})`,
            );
            B.line("call void @scr_dyn_this_pop()");
            return r;
          },
        );
        const out = host.own({ name: t, type: e.type });
        host.emitPendingCheck();
        return out;
      }
      let argsPtr = "null";
      if (args.length > 0) {
        const arr = B.slot();
        B.entryAllocas.push(`${arr} = alloca [${args.length} x ptr]`);
        args.forEach((a, i) => {
          const p = B.tmp();
          B.line(
            `${p} = getelementptr inbounds [${args.length} x ptr], ptr ${arr}, i64 0, ${host.sizeType} ${i}`,
          );
          B.line(`store ptr ${a.name}, ptr ${p}`);
        });
        argsPtr = arr;
      }
      const t = B.tmp();
      const name = calleeName();
      B.line(`call void @scr_dyn_this_push_dyn(ptr ${receiver?.name ?? "null"})`);
      B.line(
        `${t} = call ptr @scr_dyn_call(ptr ${callee.name}, ptr ${argsPtr}, ${host.sizeType} ${args.length}, ptr ${name})`,
      );
      B.line("call void @scr_dyn_this_pop()");
      const out = host.own({ name: t, type: e.type });
      host.emitPendingCheck();
      return out;
    }
    case "dynInvoke": {
      // Prototype-method dispatch on a dyn receiver: everything is
      // BORROWED by scr_dyn_invoke; the result is owned and may ride a
      // pending exception.
      const recv = emitBorrowedInput(host, e.recv);
      // A call named isPrototypeOf reads the inherited Object.prototype
      // method when the receiver's chain does not define it.
      const prepare =
        e.method === "isPrototypeOf"
          ? "scr_dyn_prepare_method_inherited"
          : "scr_dyn_prepare_method";
      host.declare(`declare ptr @${prepare}(ptr, ptr)`);
      let prepared: string;
      if (jsIcMethods(host)) {
        // Dynamic-tier code reads the method through the site's cache.
        prepared = emitJsIcMethod(host, e, recv.name);
      } else {
        prepared = B.tmp();
        B.line(`${prepared} = call ptr @${prepare}(ptr ${recv.name}, ptr ${host.cstr(e.method)})`);
      }
      host.own({ name: prepared, type: { kind: "dyn" } });
      host.emitPendingCheck();
      if (e.spreads !== undefined && e.spreads.length > 0) {
        // `recv.m(...xs)`: pack the arguments left-to-right (spread
        // positions flatten their dyn arrays, throwing V8's spread-call
        // TypeError for non-iterable kinds) and run the call through the
        // prepared method — or, when it is NULL, full method dispatch
        // (arrays and native handles), with `this` bound to the receiver.
        // The argument list evaluation follows the method read, as JS
        // orders it.
        host.declare(`declare ptr @scr_dyn_new_arr()`);
        host.declare(`declare void @scr_dyn_arr_push(ptr, ptr)`);
        host.declare(`declare void @scr_dyn_arr_push_spread(ptr, ptr, ptr)`);
        host.declare(`declare ptr @scr_dyn_invoke_prepared_spread(ptr, ptr, ptr, ptr, ptr)`);
        const spreadAt = new Map(e.spreads.map((s) => [s.arg, s.what]));
        const pack = B.tmp();
        B.line(`${pack} = call ptr @scr_dyn_new_arr()`);
        host.own({ name: pack, type: DYN });
        e.args.forEach((a, i) => {
          const spreadWhat = spreadAt.get(i);
          const v = spreadWhat === undefined ? host.emitExpr(a) : emitBorrowedInput(host, a);
          if (spreadWhat !== undefined) {
            B.line(
              `call void @scr_dyn_arr_push_spread(ptr ${pack}, ptr ${v.name}, ptr ${host.cstr(spreadWhat)})`,
            );
            host.emitPendingCheck();
          } else {
            host.toHeap(v);
            B.line(`call void @scr_dyn_arr_push(ptr ${pack}, ptr ${v.name})`);
          }
        });
        const name = dynInvokeCalleeName(host, e);
        const t = B.tmp();
        B.line(
          `${t} = call ptr @scr_dyn_invoke_prepared_spread(ptr ${recv.name}, ptr ${prepared}, ptr ${host.cstr(e.method)}, ptr ${pack}, ptr ${name})`,
        );
        const out = host.own({ name: t, type: e.type });
        host.emitPendingCheck();
        return out;
      }
      const args = e.args.map((a) => emitBorrowedInput(host, a));
      // A closure registered as a 'message' listener gets a typed message
      // entry: ports deliver messages of its parameter's layout without
      // decoding them to checked-dynamic values first.
      const listener = messageListenerArg(e);
      if (listener !== null) {
        const entry = host.dyn.messageListenerHelper(listener);
        if (entry !== null) {
          host.declare(`declare void @scr_dyn_func_set_message(ptr, ptr, ptr)`);
          B.line(
            `call void @scr_dyn_func_set_message(ptr ${args[1]!.name}, ptr @${host.dyn.dynFuncThunkHelper(listener)}, ptr @${entry})`,
          );
        }
      }
      // Buffer.prototype method names take their scr_bytes_dyn.c entry, which
      // runs them on Buffer receivers and dispatches any other receiver.
      // Each call passes its method name's id slot, so only the first call
      // looks the name up.
      const invoke = DYN_BUFFER_METHODS.get(e.method) ?? "scr_dyn_invoke_prepared_id";
      const discardedPush =
        discarded && e.method === "push" && invoke === "scr_dyn_invoke_prepared_id";
      const fast = !discardedPush && invoke === "scr_dyn_invoke_prepared_id" && jsEntrySites(host);
      if (fast || args.some((a) => a.type.kind === "jsval")) {
        const name = discardedPush ? host.cstr(e.calleeName) : dynInvokeCalleeName(host, e);
        if (discardedPush)
          host.declare(
            `declare void @scr_dyn_invoke_discard_id(ptr, ptr, ptr, ptr, ptr, ${host.sizeType}, ptr)`,
          );
        else host.declare(`declare ptr @${invoke}(ptr, ptr, ptr, ptr, ptr, ${host.sizeType}, ptr)`);
        const t = emitJsvalArgumentsCall(host, prepared, recv.name, args, fast, (argsPtr) => {
          const site = `ptr ${recv.name}, ptr ${prepared}, ptr ${host.cstr(e.method)}, ptr ${host.methodIdSlot(e.method)}, ptr ${argsPtr}, ${host.sizeType} ${args.length}, ptr ${name}`;
          if (discardedPush) {
            B.line(`call void @scr_dyn_invoke_discard_id(${site})`);
            return "null";
          }
          const r = B.tmp();
          B.line(`${r} = call ptr @${invoke}(${site})`);
          return r;
        });
        if (discardedPush) {
          host.emitPendingCheck();
          return { name: "", type: VOID };
        }
        const out = host.own({ name: t, type: e.type });
        host.emitPendingCheck();
        return out;
      }
      let argsPtr = "null";
      if (args.length > 0) {
        const arr = B.slot();
        B.entryAllocas.push(`${arr} = alloca [${args.length} x ptr]`);
        args.forEach((a, i) => {
          const p = B.tmp();
          B.line(
            `${p} = getelementptr inbounds [${args.length} x ptr], ptr ${arr}, i64 0, ${host.sizeType} ${i}`,
          );
          B.line(`store ptr ${a.name}, ptr ${p}`);
        });
        argsPtr = arr;
      }
      // A statement-position push drops the new length, so its entry
      // need not box it.
      if (discarded && e.method === "push" && invoke === "scr_dyn_invoke_prepared_id") {
        host.declare(
          `declare void @scr_dyn_invoke_discard_id(ptr, ptr, ptr, ptr, ptr, ${host.sizeType}, ptr)`,
        );
        B.line(
          `call void @scr_dyn_invoke_discard_id(ptr ${recv.name}, ptr ${prepared}, ptr ${host.cstr(e.method)}, ptr ${host.methodIdSlot(e.method)}, ptr ${argsPtr}, ${host.sizeType} ${args.length}, ptr ${host.cstr(e.calleeName)})`,
        );
        host.emitPendingCheck();
        return { name: "", type: VOID };
      }
      host.declare(`declare ptr @${invoke}(ptr, ptr, ptr, ptr, ptr, ${host.sizeType}, ptr)`);
      const name = dynInvokeCalleeName(host, e);
      const t = B.tmp();
      B.line(
        `${t} = call ptr @${invoke}(ptr ${recv.name}, ptr ${prepared}, ptr ${host.cstr(e.method)}, ptr ${host.methodIdSlot(e.method)}, ptr ${argsPtr}, ${host.sizeType} ${args.length}, ptr ${name})`,
      );
      const out = host.own({ name: t, type: e.type });
      host.emitPendingCheck();
      return out;
    }
    case "dynArrLit": {
      // A dyn array built element-by-element: ownership of each dyn
      // element MOVES into the array (scr_dyn_arr_push's contract).
      host.declare(`declare ptr @scr_dyn_new_arr()`);
      host.declare(`declare void @scr_dyn_arr_push(ptr, ptr)`);
      const arr = B.tmp();
      B.line(`${arr} = call ptr @scr_dyn_new_arr()`);
      const out = host.own({ name: arr, type: e.type });
      for (const el of e.elems) {
        const v = host.emitExpr(el);
        host.toHeap(v);
        B.line(`call void @scr_dyn_arr_push(ptr ${arr}, ptr ${v.name})`);
      }
      return out;
    }
    case "dynObjLit": {
      // A dyn object built member-by-member: key then value, source
      // order. scr_dyn_key_set BORROWS all three (the member retains the
      // value in); the receiver is a fresh OBJ, so the non-object throw
      // paths are unreachable here.
      host.declare(`declare ptr @scr_dyn_new_obj()`);
      host.declare(`declare void @scr_dyn_key_set(ptr, ptr, ptr)`);
      host.declare(`declare void @scr_dyn_key_set_computed(ptr, ptr, ptr)`);
      const obj = B.tmp();
      B.line(`${obj} = call ptr @scr_dyn_new_obj()`);
      const out = host.own({ name: obj, type: e.type });
      const cached = jsIcMethods(host);
      for (const f of e.fields ?? []) {
        const k = emitBorrowedInput(host, f.key);
        const v = emitBorrowedInput(host, f.value);
        // A literal member is a property definition, not an assignment:
        // `{ ["__proto__"]: v }` creates an own data property instead of
        // running Object.prototype's prototype setter (scr_json.c). The
        // object model build answers that, and this spelling selects it
        // (runtime-features.ts).
        if (isProtoKeyLiteral(f.key)) {
          host.declare(`declare void @scr_dyn_key_define(ptr, ptr, ptr)`);
          B.line(`call void @scr_dyn_key_define(ptr ${obj}, ptr ${k.name}, ptr ${v.name})`);
          host.emitPendingCheck();
          continue;
        }
        if (cached && jsIcLiteralKey(f.key) !== null) {
          emitJsIcLiteralMember(host, obj, k.name, v.name);
          continue;
        }
        if (f.key.kind !== "strLit" && host.jsObjectModel) {
          // A key computed at run time can name `__proto__` too, and the
          // member is a property definition: the object model build defines
          // the own property (coercing the key first for a dynamic one)
          // instead of replacing the literal's [[Prototype]] (scr_json.c).
          // The compile-time spellings are the strLit keys above.
          if (f.key.type.kind === "dyn") {
            host.declare(`declare void @scr_dyn_key_define_computed(ptr, ptr, ptr)`);
            B.line(
              `call void @scr_dyn_key_define_computed(ptr ${obj}, ptr ${k.name}, ptr ${v.name})`,
            );
          } else {
            host.declare(`declare void @scr_dyn_key_define(ptr, ptr, ptr)`);
            B.line(`call void @scr_dyn_key_define(ptr ${obj}, ptr ${k.name}, ptr ${v.name})`);
          }
          host.emitPendingCheck();
          continue;
        }
        B.line(
          `call void @${f.key.type.kind === "dyn" ? "scr_dyn_key_set_computed" : "scr_dyn_key_set"}(ptr ${obj}, ptr ${k.name}, ptr ${v.name})`,
        );
        host.emitPendingCheck();
      }
      return out;
    }
    case "unionWrap": {
      // Construct a fresh immutable tagged box. Ownership of a refcounted
      // payload MOVES into the union; scalars ride the slot. Unit arms
      // carry NO payload: every wrap yields THE interned immortal
      // instance for this (union, tag) — no allocation, and the frame's
      // release is a no-op (rc == SIZE_MAX).
      const arm = e.value.type;
      if (isUnitType(arm)) {
        return host.own({ name: host.unitInstanceRef(e.unionId, e.tag), type: e.type });
      }
      // A VOID payload (a void call wrapping into an undefined arm):
      // evaluate for effects, produce the interned unit instance.
      if (arm.kind === "void") {
        host.emitExpr(e.value);
        return host.own({ name: host.unitInstanceRef(e.unionId, e.tag), type: e.type });
      }
      const v = host.emitExpr(e.value);
      if (isRefCounted(arm)) host.toHeap(v);
      return host.own({ name: host.unionNewOwned(e.unionId, e.tag, v), type: e.type });
    }
    case "unionNarrow": {
      // Payload extraction where tsc's control-flow narrowing proved the
      // tag; the guard verifies it (narrow-guards.ts). Ref payloads come
      // out +1. The receiver is consumed before any later expression.
      const u = host.emitUnionProjection(e.value);
      const arm = e.type;
      if (isUnitType(arm))
        throw new InternalCompilerError(`llvm emitter bug: unionNarrow to unit arm ${arm.kind}`);
      emitUnionNarrowGuard(host, u.name, e.unionId, e.tag);
      const v = host.unionExtract(u.name, e.unionId, arm);
      return host.own({ name: v, type: arm });
    }
    case "unionDisc": {
      // Shared-field read `r.kind`: switch on the runtime tag and read
      // the (same-typed) field from the concretely-typed payload.
      // Ref-counted results come out retained (+1), owned by this frame.
      const u = host.emitUnionProjection(e.value);
      const def = host.unionsById.get(e.unionId);
      if (!def)
        throw new InternalCompilerError(
          `llvm emitter bug: unionDisc of unknown union ${e.unionId}`,
        );
      const ty = host.llType(e.type);
      const slot = B.slot();
      B.entryAllocas.push(`${slot} = alloca ${ty}`);
      const join = B.newLabel("ud.j");
      host.unionTagSwitch(
        u.name,
        def,
        (arm) => {
          if (arm.kind !== "record" && arm.kind !== "object") {
            throw new LlvmUnsupportedError(`unionDisc:${arm.kind}`, e.loc);
          }
          const payload = host.unionPeek(u.name, def.id);
          const { ptr, type, inline } =
            arm.kind === "object"
              ? host.classFieldPtr(payload, arm.className, e.field, "compressed")
              : host.recordFieldPtr(payload, arm.shapeId, e.field);
          const nullable =
            arm.kind === "object" ? host.nullableFields.get(arm.className, e.field) : null;
          if (inline) {
            B.line(`store ${ty} ${host.inlineFieldUnion(ptr, type)}, ptr ${slot}`);
            B.br(join);
            return;
          }
          const v =
            arm.kind === "object"
              ? host.int32Slots.isField(arm.className, e.field)
                ? host.loadInt32Field(ptr, e.type).name
                : host.loadField(ptr, type, false)
              : host.loadRecordField(ptr, type, false);
          // An optional checked-dynamic field whose value is the ABSENT
          // marker has no own property: the read answers undefined, the
          // value Node's property read gives, so the marker never reaches
          // the caller (which would make a destination property absent).
          if (
            arm.kind === "record" &&
            type.kind === "dyn" &&
            host.recordShape(arm.shapeId).fields.find((f) => f.name === e.field)?.optional === true
          ) {
            host.declare(`declare ptr @scr_dyn_undefined()`);
            host.declare(`declare ptr @scr_dyn_retain_v(ptr)`);
            const absent = B.tmp();
            B.line(`${absent} = icmp eq ptr ${v}, ${host.dynAbsentRef()}`);
            const lAbsent = B.newLabel("ud.absent");
            const lPresent = B.newLabel("ud.present");
            B.condBr(absent, lAbsent, lPresent);
            B.startBlock(lAbsent);
            const un = B.tmp();
            const r = B.tmp();
            B.line(`${un} = call ptr @scr_dyn_undefined()`);
            B.line(`${r} = call ptr @scr_dyn_retain_v(ptr ${un})`);
            B.line(`store ptr ${r}, ptr ${slot}`);
            B.br(join);
            B.startBlock(lPresent);
          }
          const value = nullable
            ? host.nullableToOwnedUnion(v, nullable)
            : isRefCounted(e.type)
              ? host.retainFrame(v, e.type)
              : v;
          B.line(`store ${ty} ${value}, ptr ${slot}`);
          B.br(join);
        },
        host.unionFieldGroups(def, e.field),
      );
      B.startBlock(join);
      const t = B.tmp();
      B.line(`${t} = load ${ty}, ptr ${slot}`);
      return host.own({ name: t, type: e.type });
    }
    case "unionKeyGet": {
      // The unionDisc generalization: switch on the runtime tag; each
      // arm answers at the JOIN type — a declared field reads its slot
      // (wrapping an arm-typed answer into the join), an index-signature
      // arm rides the shared keyed-read chain (owned result, missing-key
      // policy included), and a unit arm answers the interned undefined
      // arm (the optional-chain tail's short-circuit value).
      const u = emitBorrowedInput(host, e.value);
      const k = emitBorrowedInput(host, e.key);
      const def = host.unionsById.get(e.unionId);
      if (!def)
        throw new InternalCompilerError(
          `llvm emitter bug: unionKeyGet of unknown union ${e.unionId}`,
        );
      const resultDef = e.type.kind === "union" ? host.unionsById.get(e.type.unionId) : undefined;
      const literal = e.key.kind === "strLit" ? e.key.value : null;
      const ty = host.llType(e.type);
      const slot = B.slot();
      B.entryAllocas.push(`${slot} = alloca ${ty}`);
      const join = B.newLabel("ukg.j");
      // A dyn-typed join: unit and missing-key answers are the dyn unit
      // values, and every static answer keeps the field's own box or
      // converts into a fresh one. The frontend admits only answers that
      // need no copy (a dyn field, a units-only value), so a record answer
      // here is a lowering bug.
      const storeDynUnit = (): void => {
        host.declare(`declare ptr @scr_dyn_undefined()`);
        host.declare(`declare ptr @scr_dyn_retain_v(ptr)`);
        const un = B.tmp();
        const r = B.tmp();
        B.line(`${un} = call ptr @scr_dyn_undefined()`);
        B.line(`${r} = call ptr @scr_dyn_retain_v(ptr ${un})`);
        B.line(`store ptr ${r}, ptr ${slot}`);
      };
      const storeDynOf = (ft: IrType, value: string, optional?: boolean): void => {
        if (ft.kind === "dyn") {
          host.declare(`declare ptr @scr_dyn_retain_v(ptr)`);
          // An optional checked-dynamic field's ABSENT marker says the
          // source has no such property. A read of it answers undefined
          // (Node's property read), so the value a caller keeps is
          // present-with-undefined, never absent: leaking the marker would
          // leave the destination's optional property absent.
          if (optional === true) {
            const absent = B.tmp();
            B.line(`${absent} = icmp eq ptr ${value}, ${host.dynAbsentRef()}`);
            const lAbsent = B.newLabel("ukg.absent");
            const lPresent = B.newLabel("ukg.present");
            B.condBr(absent, lAbsent, lPresent);
            B.startBlock(lAbsent);
            storeDynUnit();
            B.br(join);
            B.startBlock(lPresent);
          }
          const r = B.tmp();
          B.line(`${r} = call ptr @scr_dyn_retain_v(ptr ${value})`);
          B.line(`store ptr ${r}, ptr ${slot}`);
          return;
        }
        if (ft.kind === "void") {
          storeDynUnit();
          return;
        }
        const conv = B.tmp();
        B.line(`${conv} = call ptr @${host.dyn.toDynHelper(ft)}(${host.llType(ft)} ${value})`);
        B.line(`store ptr ${conv}, ptr ${slot}`);
      };
      host.unionTagSwitch(u.name, def, (arm) => {
        if (isUnitType(arm)) {
          if (e.type.kind === "dyn") {
            // A dyn-typed chain: the unit path is the undefined dyn
            // value — dyn represents undefined directly.
            host.declare(`declare ptr @scr_dyn_undefined()`);
            host.declare(`declare ptr @scr_dyn_retain_v(ptr)`);
            const un = B.tmp();
            const r = B.tmp();
            B.line(`${un} = call ptr @scr_dyn_undefined()`);
            B.line(`${r} = call ptr @scr_dyn_retain_v(ptr ${un})`);
            B.line(`store ptr ${r}, ptr ${slot}`);
            B.br(join);
            return;
          }
          const tag = resultDef?.arms.findIndex((a) => a.kind === "undefinedT") ?? -1;
          if (tag < 0 || e.type.kind !== "union") {
            throw new InternalCompilerError(
              "llvm emitter bug: unionKeyGet unit arm without an undefined result arm",
            );
          }
          B.line(`store ptr ${host.unitInstanceRef(e.type.unionId, tag)}, ptr ${slot}`);
          B.br(join);
          return;
        }
        if (arm.kind === "array") {
          // A NUMBER-keyed element read (the chain-tail form): the
          // runtime getter answers owned (+1 for ref elements); invalid
          // indices trap. The result wraps into the join when unit arms
          // widened it.
          const payload = host.unionPeek(u.name, def.id);
          const acc = elemAccess(arm.elem);
          const accTy = acc === "f64" ? "double" : acc === "bool" ? "i1" : "ptr";
          host.declare(
            `declare ${acc === "bool" ? "zeroext i1" : accTy} @scr_arr_get_${acc}(ptr, double)`,
          );
          const v = B.tmp();
          B.line(`${v} = call ${accTy} @scr_arr_get_${acc}(ptr ${payload}, double ${k.name})`);
          // The array arm may be shared with a union array view
          // (arrayRetype): the element is checked before it is the arm's.
          if (acc === "ref") host.guardRetargetedElem(v, arm.elem);
          if (typeEquals(arm.elem, e.type)) {
            B.line(`store ${ty} ${v}, ptr ${slot}`);
            B.br(join);
            return;
          }
          if (arm.elem.kind === "union" && e.type.kind === "union") {
            const widened = emitUnionWiden(host, v, arm.elem.unionId, e.type.unionId, true);
            B.line(`store ptr ${widened}, ptr ${slot}`);
            B.br(join);
            return;
          }
          const tag = resultDef?.arms.findIndex((a) => typeEquals(a, arm.elem)) ?? -1;
          if (tag < 0 || e.type.kind !== "union" || isUnitType(arm.elem)) {
            throw new InternalCompilerError(
              `llvm emitter bug: unionKeyGet element ${arm.elem.kind} outside the join`,
            );
          }
          // The element read is already owned (+1) — ownership MOVES
          // into the union box, no extra retain.
          B.line(
            `store ptr ${host.unionNewOwned(e.type.unionId, tag, { name: v, type: arm.elem })}, ptr ${slot}`,
          );
          B.br(join);
          return;
        }
        // A scalar primitive arm under a LITERAL key the frontend proved
        // the primitive does not declare (`{ url?: string } | "pending"`
        // read as `x?.url`): JS boxes the primitive, finds no such
        // property, and answers undefined — the record arm's
        // missing-key answer below.
        if (
          literal !== null &&
          (arm.kind === "string" ||
            arm.kind === "f64" ||
            arm.kind === "bool" ||
            arm.kind === "bigint")
        ) {
          if (e.type.kind === "dyn") {
            storeDynUnit();
            B.br(join);
            return;
          }
          const tag = resultDef?.arms.findIndex((a) => a.kind === "undefinedT") ?? -1;
          if (tag < 0 || e.type.kind !== "union") {
            throw new InternalCompilerError(
              "llvm emitter bug: unionKeyGet primitive arm without an undefined result arm",
            );
          }
          B.line(`store ptr ${host.unitInstanceRef(e.type.unionId, tag)}, ptr ${slot}`);
          B.br(join);
          return;
        }
        if (arm.kind !== "record") throw new LlvmUnsupportedError(`unionKeyGet:${arm.kind}`, e.loc);
        const shape = host.recordShape(arm.shapeId);
        const payload = host.unionPeek(u.name, def.id);
        const declared =
          literal !== null ? shape.fields.find((f) => f.name === literal) : undefined;
        if (declared) {
          const {
            ptr,
            type: ft,
            inline,
          } = host.recordFieldPtr(payload, arm.shapeId, declared.name);
          const v = host.loadRecordField(ptr, ft, inline);
          if (e.type.kind === "dyn") {
            storeDynOf(ft, v, declared.optional);
            B.br(join);
            return;
          }
          if (typeEquals(ft, e.type)) {
            // An inline union field's stack box is copied into a heap box.
            const owned = inline
              ? host.inlineFieldUnion(ptr, ft)
              : isRefCounted(ft)
                ? host.retainFrame(v, ft)
                : v;
            B.line(`store ${ty} ${owned}, ptr ${slot}`);
            B.br(join);
            return;
          }
          if (ft.kind === "union" && e.type.kind === "union") {
            const widened = emitUnionWiden(host, v, ft.unionId, e.type.unionId, false);
            B.line(`store ptr ${widened}, ptr ${slot}`);
            B.br(join);
            return;
          }
          const tag = resultDef?.arms.findIndex((a) => typeEquals(a, ft)) ?? -1;
          if (tag < 0 || e.type.kind !== "union" || isUnitType(ft)) {
            throw new InternalCompilerError(
              `llvm emitter bug: unionKeyGet arm answer ${ft.kind} outside the join`,
            );
          }
          const wrapped =
            ft.kind === "f64" || ft.kind === "bool"
              ? host.unionNewOwned(e.type.unionId, tag, { name: v, type: ft })
              : host.unionNewOwned(e.type.unionId, tag, {
                  name: host.retainHeap(v, ft),
                  type: ft,
                });
          B.line(`store ptr ${wrapped}, ptr ${slot}`);
          B.br(join);
          return;
        }
        // A declared-only arm without the literal key: the object has no
        // such own property, so the read answers undefined.
        if (literal !== null && !shape.indexValue) {
          if (e.type.kind === "dyn") {
            storeDynUnit();
            B.br(join);
            return;
          }
          const tag = resultDef?.arms.findIndex((a) => a.kind === "undefinedT") ?? -1;
          if (tag < 0 || e.type.kind !== "union") {
            throw new InternalCompilerError(
              "llvm emitter bug: unionKeyGet missing key without an undefined result arm",
            );
          }
          B.line(`store ptr ${host.unitInstanceRef(e.type.unionId, tag)}, ptr ${slot}`);
          B.br(join);
          return;
        }
        // Index-signature arm (or declared-only shape under a runtime
        // key): the shared keyed-read chain — a literal key naming no
        // declared field touches only the overflow map.
        host.keyedRecordReadInto(
          slot,
          join,
          payload,
          k.name,
          arm.shapeId,
          e.type,
          literal !== null && !!shape.indexValue,
          e.loc,
        );
      });
      B.startBlock(join);
      const t = B.tmp();
      B.line(`${t} = load ${ty}, ptr ${slot}`);
      return host.own({ name: t, type: e.type });
    }
    case "unionIsTag": {
      // A pure tag compare — the box is borrowed, no payload is touched.
      const u = host.emitUnionProjection(e.value);
      const nullable = host.nullableUnions.get(e.unionId);
      const t = B.tmp();
      if (nullable)
        return { name: emitNullableIsTag(B, nullable, u.name, e.tag, e.negated), type: e.type };
      const tag = host.unionTag(u.name, e.unionId);
      B.line(`${t} = icmp ${e.negated ? "ne" : "eq"} i32 ${tag}, ${e.tag}`);
      return { name: t, type: e.type };
    }
    case "dynKeyGet": {
      // Keyed read on the checked-dynamic tree through the one interned helper — the
      // non-optional form throws JS's TypeError on an undefined/null
      // receiver, and HANDLE receivers can throw the "not supported yet"
      // error for unmodeled properties on EITHER form; the result is owned (+1).
      const d = emitBorrowedInput(host, e.value);
      const k = emitBorrowedInput(host, e.key);
      const helper =
        e.key.type.kind === "dyn" ? host.dyn.dynComputedKeyGetHelper() : host.dyn.dynKeyGetHelper();
      const t = B.tmp();
      const generic = `call ptr @${helper}(ptr ${d.name}, ptr ${k.name}, i1 ${e.optional ? "true" : "false"})`;
      const inherited =
        e.key.kind === "strLit" &&
        (INHERITED_OBJECT_MEMBERS.has(e.key.value) ||
          ARRAY_PROTOTYPE_MEMBER_NAMES.has(e.key.value));
      // Object.prototype itself answers its own members before the ordinary
      // read (which fences reflection on the prototype); an array answers
      // the methods its prototype installs.
      let prototypeJoin: { member: string; from: string; join: string } | null = null;
      if (inherited) {
        host.declare(`declare ptr @scr_dyn_object_prototype_member(ptr, ptr)`);
        const member = B.tmp();
        B.line(
          `${member} = call ptr @scr_dyn_object_prototype_member(ptr ${d.name}, ptr ${k.name})`,
        );
        const isMember = B.tmp();
        B.line(`${isMember} = icmp ne ptr ${member}, null`);
        const from = B.newLabel("dkg.op");
        const read = B.newLabel("dkg.rd");
        const join = B.newLabel("dkg.opj");
        B.condBr(isMember, from, read);
        B.startBlock(from);
        B.br(join);
        B.startBlock(read);
        prototypeJoin = { member, from, join };
      }
      if (e.key.kind === "strLit") {
        // A constant key on an ordinary object reads through the site's
        // cache; every other receiver keeps the shared helper.
        host.declare(`declare ptr @scr_dyn_obj_read_ic(ptr, ptr, ptr)`);
        const isObject = B.tmp();
        B.line(`${isObject} = icmp eq i32 ${host.dynKind(d.name)}, ${DYN_KIND.OBJ}`);
        const cached = B.newLabel("dkg.ic");
        const shared = B.newLabel("dkg.any");
        const join = B.newLabel("dkg.j");
        B.condBr(isObject, cached, shared);
        B.startBlock(cached);
        const fast = B.tmp();
        B.line(
          `${fast} = call ptr @scr_dyn_obj_read_ic(ptr ${d.name}, ptr ${k.name}, ptr ${host.dynReadIcSite()})`,
        );
        B.br(join);
        B.startBlock(shared);
        const slow = B.tmp();
        B.line(`${slow} = ${generic}`);
        B.br(join);
        B.startBlock(join);
        B.line(`${t} = phi ptr [ ${fast}, %${cached} ], [ ${slow}, %${shared} ]`);
      } else {
        B.line(`${t} = ${generic}`);
      }
      let result = t;
      if (prototypeJoin) {
        // An undefined read of an Object.prototype member name, or of an
        // Array.prototype method on an array, answers the member the
        // receiver inherits (scr_dyn_invoke.c; the frontend links that unit
        // for these reads).
        host.declare(`declare ptr @scr_dyn_inherited_read(ptr, ptr, ptr)`);
        const read = B.tmp();
        B.line(
          `${read} = call ptr @scr_dyn_inherited_read(ptr ${d.name}, ptr ${k.name}, ptr ${t})`,
        );
        const readEnd = B.newLabel("dkg.rde");
        B.br(readEnd);
        B.startBlock(readEnd);
        B.br(prototypeJoin.join);
        B.startBlock(prototypeJoin.join);
        result = B.tmp();
        B.line(
          `${result} = phi ptr [ ${prototypeJoin.member}, %${prototypeJoin.from} ], [ ${read}, %${readEnd} ]`,
        );
      }
      const out = host.own({ name: result, type: e.type });
      host.emitPendingCheck();
      return out;
    }
    case "dynHasKey": {
      const value = emitBorrowedInput(host, e.value);
      const key = host.emitExpr({
        kind: "strLit",
        value: e.key,
        type: { kind: "string" },
        loc: e.loc,
      });
      host.declare(`declare zeroext i1 @scr_dyn_in(ptr, ptr)`);
      const raw = B.tmp();
      B.line(`${raw} = call zeroext i1 @scr_dyn_in(ptr ${value.name}, ptr ${key.name})`);
      host.emitPendingCheck();
      if (!e.negated) return { name: raw, type: e.type };
      const neg = B.tmp();
      B.line(`${neg} = xor i1 ${raw}, true`);
      return { name: neg, type: e.type };
    }
    case "dynScalarEq": {
      // dyn vs scalar strict equality: kind test + payload compare.
      // Operands emit in SOURCE order; the dyn side is found by type.
      // Both borrowed, no allocation.
      const inputs = emitBorrowedInputs(host, [e.left, e.right]);
      const l = inputs[0]!,
        r = inputs[1]!;
      const [d, s, st] = e.left.type.kind === "dyn" ? [l, r, e.right.type] : [r, l, e.left.type];
      let test: string;
      if (st.kind === "dyn") {
        // dyn vs dyn: whole-dyn strict equality.
        host.declare(`declare zeroext i1 @scr_dyn_strict_eq(ptr, ptr)`);
        test = B.tmp();
        B.line(`${test} = call zeroext i1 @scr_dyn_strict_eq(ptr ${l.name}, ptr ${r.name})`);
      } else {
        const kd = host.dynKind(d.name);
        const kindOk = B.tmp();
        const wantKind =
          st.kind === "string" ? DYN_KIND.STR : st.kind === "f64" ? DYN_KIND.NUM : DYN_KIND.BOOL;
        B.line(`${kindOk} = icmp eq i32 ${kd}, ${wantKind}`);
        const slot = B.slot();
        B.entryAllocas.push(`${slot} = alloca i1`);
        B.line(`store i1 false, ptr ${slot}`);
        const lCmp = B.newLabel("dse.c");
        const lj = B.newLabel("dse.j");
        B.condBr(kindOk, lCmp, lj);
        B.startBlock(lCmp);
        const pv = B.tmp();
        const eq = B.tmp();
        if (st.kind === "string") {
          B.line(`${pv} = getelementptr inbounds i8, ptr ${d.name}, i64 16 ; ->v.str`);
          const sv = B.tmp();
          B.line(`${sv} = load ptr, ptr ${pv}`);
          const literal = e.left.type.kind === "dyn" ? e.right : e.left;
          if (literal.kind === "strLit") {
            // A literal side compares its length and bytes inline, as typed
            // string equality does (no runtime call for short literals).
            B.line(`${eq} = call zeroext i1 ${host.literalEquals(literal.value)}(ptr ${sv})`);
          } else {
            host.declare(`declare zeroext i1 @scr_str_eq(ptr, ptr)`);
            B.line(`${eq} = call zeroext i1 @sc_str_eq(ptr ${sv}, ptr ${s.name})`);
          }
        } else if (st.kind === "f64") {
          B.line(`${pv} = getelementptr inbounds i8, ptr ${d.name}, i64 16 ; ->v.num`);
          const nv = B.tmp();
          B.line(`${nv} = load double, ptr ${pv}`);
          B.line(`${eq} = fcmp oeq double ${nv}, ${s.name}`);
        } else {
          B.line(`${pv} = getelementptr inbounds i8, ptr ${d.name}, i64 16 ; ->v.b`);
          const raw = B.tmp();
          const bv = B.tmp();
          B.line(`${raw} = load i8, ptr ${pv}`);
          B.line(`${bv} = trunc i8 ${raw} to i1`);
          B.line(`${eq} = icmp eq i1 ${bv}, ${s.name}`);
        }
        B.line(`store i1 ${eq}, ptr ${slot}`);
        B.br(lj);
        B.startBlock(lj);
        test = B.tmp();
        B.line(`${test} = load i1, ptr ${slot}`);
      }
      if (!e.negated) return { name: test, type: e.type };
      const neg = B.tmp();
      B.line(`${neg} = xor i1 ${test}, true`);
      return { name: neg, type: e.type };
    }
    case "dynTest": {
      const unboxed = emitJsvalUnitTest(host, e);
      if (unboxed !== null) return unboxed;
      // Scalar tests preserve existing owners. Brand tests may materialize
      // a native view, so only independently owned locals borrow there.
      const d = preservesDynTest(e.test)
        ? host.emitReadReceiver(e.value)
        : emitBorrowedInput(host, e.value);
      let test: string;
      if (e.test === "bytes") {
        host.declare(`declare zeroext i1 @scr_dyn_typed_array_is(ptr, i32)`);
        test = B.tmp();
        B.line(
          `${test} = call zeroext i1 @scr_dyn_typed_array_is(ptr ${d.name}, i32 ${BYTES_ELEM_NUM[e.bytesElem ?? "u8"]})`,
        );
      } else if (e.test === "classCapsule") {
        host.declare(`declare zeroext i1 @scr_dyn_is_class_capsule(ptr)`);
        test = B.tmp();
        B.line(`${test} = call zeroext i1 @scr_dyn_is_class_capsule(ptr ${d.name})`);
      } else if (e.test === "truthy") {
        host.declare(`declare zeroext i1 @scr_dyn_truthy(ptr)`);
        test = B.tmp();
        B.line(`${test} = call zeroext i1 @scr_dyn_truthy(ptr ${d.name})`);
      } else if (e.test === "error") {
        // `u instanceof Error`: the checked-dynamic tree's error encoding — an object
        // carrying the reserved "%error" marker key, a registered native
        // Error view.
        const kd = host.dynKind(d.name);
        const isObj = B.tmp();
        B.line(`${isObj} = icmp eq i32 ${kd}, ${DYN_KIND.OBJ}`);
        const slot = B.slot();
        B.entryAllocas.push(`${slot} = alloca i1`);
        host.declare(`declare zeroext i1 @scr_dyn_ref_is_error(ptr)`);
        const nativeError = B.tmp();
        B.line(`${nativeError} = call zeroext i1 @scr_dyn_ref_is_error(ptr ${d.name})`);
        B.line(`store i1 ${nativeError}, ptr ${slot}`);
        const lObj = B.newLabel("dts.o");
        const lj = B.newLabel("dts.j");
        B.condBr(isObj, lObj, lj);
        B.startBlock(lObj);
        host.declare(`declare ptr @scr_dyn_obj_get(ptr, ptr, ${host.sizeType})`);
        const m = B.tmp();
        const has = B.tmp();
        B.line(
          `${m} = call ptr @scr_dyn_obj_get(ptr ${d.name}, ptr ${host.cstr("%error")}, ${host.sizeType} 6)`,
        );
        B.line(`${has} = icmp ne ptr ${m}, null`);
        const branded = B.tmp();
        B.line(`${branded} = or i1 ${has}, ${nativeError}`);
        B.line(`store i1 ${branded}, ptr ${slot}`);
        B.br(lj);
        B.startBlock(lj);
        test = B.tmp();
        B.line(`${test} = load i1, ptr ${slot}`);
      } else {
        const kd = host.dynKind(d.name);
        const oneOf = (kinds: number[]): string => {
          let acc = "";
          for (const k of kinds) {
            const c = B.tmp();
            B.line(`${c} = icmp eq i32 ${kd}, ${k}`);
            if (acc === "") {
              acc = c;
            } else {
              const o = B.tmp();
              B.line(`${o} = or i1 ${acc}, ${c}`);
              acc = o;
            }
          }
          return acc;
        };

        // Native reference capsules answer through materialization helpers.
        const orNativeRef = (acc: string, helper: string, arg?: string): string => {
          host.declare(`declare zeroext i1 @${helper}(ptr${arg !== undefined ? ", ptr" : ""})`);
          const c = B.tmp();
          B.line(
            `${c} = call zeroext i1 @${helper}(ptr ${d.name}${arg !== undefined ? `, ptr ${arg}` : ""})`,
          );
          const o = B.tmp();
          B.line(`${o} = or i1 ${acc}, ${c}`);
          return o;
        };
        if (e.test === "promise") {
          test = oneOf([DYN_KIND.PROMISE]);
        } else if (e.test === "nullish") {
          test = oneOf([DYN_KIND.UNDEF, DYN_KIND.NULL]);
        } else if (e.test === "buffer") {
          const bytes = oneOf([DYN_KIND.BYTES]);
          const flagPtr = B.tmp();
          const flag = B.tmp();
          const buffer = B.tmp();
          B.line(
            `${flagPtr} = getelementptr inbounds i8, ptr ${d.name}, i64 ${host.abiOffset(12, 8)} ; ->buffer`,
          );
          B.line(`${flag} = load i8, ptr ${flagPtr}`);
          B.line(`${buffer} = icmp ne i8 ${flag}, 0`);
          test = B.tmp();
          B.line(`${test} = and i1 ${bytes}, ${buffer}`);
        } else if (e.test === "object") {
          // `typeof v === "object"`: objects, arrays, bytes, native
          // handles, promises, null, and native reference capsules.
          // The kind alone answers for every value but a capsule, a handle
          // and a proxy: objects, arrays, bytes, promises and null are
          // objects and never callable, and every other kind is neither.
          // Only those three ask the runtime (a capsule can hold a function,
          // a handle can be an island function, a proxy answers for its
          // target).
          const plain = oneOf([
            DYN_KIND.OBJ,
            DYN_KIND.ARR,
            DYN_KIND.BYTES,
            DYN_KIND.PROMISE,
            DYN_KIND.NULL,
          ]);
          const asks = oneOf([DYN_KIND.TYPED_REF, DYN_KIND.HANDLE, DYN_KIND.PROXY]);
          const answer = B.slot();
          B.entryAllocas.push(`${answer} = alloca i1`);
          B.line(`store i1 ${plain}, ptr ${answer}`);
          const ask = B.newLabel("dto.ask");
          const done = B.newLabel("dto.j");
          B.condBr(asks, ask, done);
          B.startBlock(ask);
          const object = orNativeRef(
            oneOf([
              DYN_KIND.OBJ,
              DYN_KIND.ARR,
              DYN_KIND.BYTES,
              DYN_KIND.HANDLE,
              DYN_KIND.PROMISE,
              DYN_KIND.PROXY,
              DYN_KIND.NULL,
            ]),
            "scr_dyn_ref_typeof_is",
            host.cstr("object"),
          );
          host.declare("declare zeroext i1 @scr_dyn_is_callable(ptr)");
          const callable = B.tmp();
          const nonCallable = B.tmp();
          const asked = B.tmp();
          B.line(`${callable} = call zeroext i1 @scr_dyn_is_callable(ptr ${d.name})`);
          B.line(`${nonCallable} = xor i1 ${callable}, true`);
          B.line(`${asked} = and i1 ${object}, ${nonCallable}`);
          B.line(`store i1 ${asked}, ptr ${answer}`);
          B.br(done);
          B.startBlock(done);
          test = B.tmp();
          B.line(`${test} = load i1, ptr ${answer}`);
        } else if (e.test === "array") {
          // Array.isArray: a native array answers inline; a capsule or a
          // Proxy asks scr_dyn_is_array, which follows the target chain and
          // throws for a revoked Proxy. `instanceof Array` stays a
          // prototype-chain walk and runs the getPrototypeOf trap. The
          // helper lives in the Proxy build of the runtime, so a program
          // without that build keeps the capsule-only test.
          if (!host.runtimeFeatures.nativeProxy) {
            test = orNativeRef(oneOf([DYN_KIND.ARR]), "scr_dyn_ref_is_array");
            if (!e.negated) return { name: test, type: e.type };
            const neg = B.tmp();
            B.line(`${neg} = xor i1 ${test}, true`);
            return { name: neg, type: e.type };
          }
          const array = oneOf([DYN_KIND.ARR]);
          const asks = oneOf([DYN_KIND.TYPED_REF, DYN_KIND.PROXY]);
          const answer = B.slot();
          B.entryAllocas.push(`${answer} = alloca i1`);
          B.line(`store i1 ${array}, ptr ${answer}`);
          const ask = B.newLabel("darr.ask");
          const store = B.newLabel("darr.store");
          const done = B.newLabel("darr.j");
          B.condBr(asks, ask, done);
          B.startBlock(ask);
          host.declare("declare zeroext i1 @scr_dyn_is_array(ptr)");
          const slow = B.tmp();
          B.line(`${slow} = call zeroext i1 @scr_dyn_is_array(ptr ${d.name})`);
          B.br(store);
          B.startBlock(store);
          B.line(`store i1 ${slow}, ptr ${answer}`);
          B.br(done);
          B.startBlock(done);
          test = B.tmp();
          B.line(`${test} = load i1, ptr ${answer}`);
        } else if (e.test === "function") {
          host.declare("declare zeroext i1 @scr_dyn_is_callable(ptr)");
          test = B.tmp();
          B.line(`${test} = call zeroext i1 @scr_dyn_is_callable(ptr ${d.name})`);
        } else {
          const kindOf: Record<string, number> = {
            bigint: DYN_KIND.BIGINT,
            symbol: DYN_KIND.SYMBOL,
            string: DYN_KIND.STR,
            number: DYN_KIND.NUM,
            boolean: DYN_KIND.BOOL,
            undefined: DYN_KIND.UNDEF,
            null: DYN_KIND.NULL,
            bytes: DYN_KIND.BYTES,
            funcKind: DYN_KIND.FUNC,
          };
          test = oneOf([kindOf[e.test]!]);
        }
      }
      if (!e.negated) return { name: test, type: e.type };
      const neg = B.tmp();
      B.line(`${neg} = xor i1 ${test}, true`);
      return { name: neg, type: e.type };
    }
    case "unionEq": {
      const direct = emitUnionEqWrappedScalar(host, e);
      if (direct) return direct;
      // Strict equality of the ARM values (tag compare + per-arm payload
      // compare — the C per-union helper, inlined). Both boxes borrowed.
      // Stack-representable operands (wrapped literals, optional array
      // reads, Map.get results) and stack-boxed locals never allocate: the
      // compare only reads tags and payloads, and each payload has its own
      // owner, so later operands cannot invalidate an earlier stack box.
      // A borrowed nullable-pointer field read projects its pointer the
      // same way; borrowableInputs already proved later operands cannot
      // replace the field.
      const operands = [e.left, e.right];
      const borrowed = borrowableInputs(host, operands);
      const inputs = operands.map((value, index) =>
        borrowed[index] ||
        host.isStackUnionSource(value) ||
        (value.kind === "varRef" && host.isStackUnionLocal(value.localId))
          ? host.emitUnionProjection(value)
          : host.emitExpr(value),
      );
      const l = inputs[0]!,
        r = inputs[1]!;
      const def = host.unionsById.get(e.unionId);
      if (!def)
        throw new InternalCompilerError(`llvm emitter bug: equality of unknown union ${e.unionId}`);
      const nullable = host.nullableUnions.get(def.id);
      if (nullable && isPointerIdentityArm(nullable)) {
        // Object identity, and NULL === NULL for the unit arm: one compare.
        const eq = B.tmp();
        B.line(`${eq} = icmp ${e.negated ? "ne" : "eq"} ptr ${l.name}, ${r.name}`);
        return { name: eq, type: e.type };
      }
      if (nullable && nullable.repr === "single" && nullable.arm.kind === "string") {
        // String arm: identical pointers are equal (the same string or the
        // same unit encoding); otherwise equal only when both hold strings
        // with the same bytes.
        const slot = B.slot();
        B.entryAllocas.push(`${slot} = alloca i1`);
        const same = B.tmp(),
          present = B.tmp();
        B.line(`${same} = icmp eq ptr ${l.name}, ${r.name}`);
        const lPresent = emitNullablePresent(B, nullable, l.name);
        const rPresent = emitNullablePresent(B, nullable, r.name);
        B.line(`${present} = and i1 ${lPresent}, ${rPresent}`);
        B.line(`store i1 ${same}, ptr ${slot}`);
        const bytes = B.newLabel("ues.b"),
          join = B.newLabel("ues.j");
        const notSame = B.tmp(),
          go = B.tmp();
        B.line(`${notSame} = xor i1 ${same}, true`);
        B.line(`${go} = and i1 ${notSame}, ${present}`);
        B.condBr(go, bytes, join);
        B.startBlock(bytes);
        const eqBytes = B.tmp();
        const literal = wrappedStringLiteral(e.right) ?? wrappedStringLiteral(e.left);
        if (literal !== null) {
          // Both hold strings here; the literal's length and bytes compare inline.
          const other = wrappedStringLiteral(e.right) !== null ? l : r;
          B.line(`${eqBytes} = call zeroext i1 ${host.literalEquals(literal)}(ptr ${other.name})`);
        } else {
          host.declare(`declare zeroext i1 @scr_str_eq(ptr, ptr)`);
          B.line(`${eqBytes} = call zeroext i1 @sc_str_eq(ptr ${l.name}, ptr ${r.name})`);
        }
        B.line(`store i1 ${eqBytes}, ptr ${slot}`);
        B.br(join);
        B.startBlock(join);
        const eq = B.tmp();
        B.line(`${eq} = load i1, ptr ${slot}`);
        if (!e.negated) return { name: eq, type: e.type };
        const ne = B.tmp();
        B.line(`${ne} = xor i1 ${eq}, true`);
        return { name: ne, type: e.type };
      }
      const slot = B.slot();
      B.entryAllocas.push(`${slot} = alloca i1`);
      const join = B.newLabel("ue.j");
      const same = B.newLabel("ue.s");
      const ltag = host.unionTag(l.name, def.id);
      const rtag = host.unionTag(r.name, def.id);
      const tagEq = B.tmp();
      B.line(`${tagEq} = icmp eq i32 ${ltag}, ${rtag}`);
      B.line(`store i1 false, ptr ${slot}`);
      B.condBr(tagEq, same, join);
      B.startBlock(same);
      host.unionTagSwitch(l.name, def, (arm) => {
        switch (arm.kind) {
          case "undefinedT":
          case "nullT":
            B.line(`store i1 true, ptr ${slot}`);
            break;
          case "f64": {
            const a = host.unionGetF64(l.name);
            const b = host.unionGetF64(r.name);
            const t = B.tmp();
            if (e.sameValue) {
              // Object.is's f64 compare: NaN equals NaN, +0 differs
              // from -0 — the runtime SameValue.
              host.declare(`declare zeroext i1 @scr_num_same_value(double, double)`);
              B.line(`${t} = call zeroext i1 @scr_num_same_value(double ${a}, double ${b})`);
            } else {
              B.line(`${t} = fcmp oeq double ${a}, ${b}`);
            }
            B.line(`store i1 ${t}, ptr ${slot}`);
            break;
          }
          case "bool": {
            const a = host.unionGetBool(l.name);
            const b = host.unionGetBool(r.name);
            const t = B.tmp();
            B.line(`${t} = icmp eq i1 ${a}, ${b}`);
            B.line(`store i1 ${t}, ptr ${slot}`);
            break;
          }
          case "string": {
            const a = host.unionPeek(l.name, def.id);
            const b = host.unionPeek(r.name, def.id);
            const t = B.tmp();
            const right = wrappedStringLiteral(e.right);
            const left = wrappedStringLiteral(e.left);
            if (right !== null) {
              B.line(`${t} = call zeroext i1 ${host.literalEquals(right)}(ptr ${a})`);
            } else if (left !== null) {
              B.line(`${t} = call zeroext i1 ${host.literalEquals(left)}(ptr ${b})`);
            } else {
              host.declare(`declare zeroext i1 @scr_str_eq(ptr, ptr)`);
              B.line(`${t} = call zeroext i1 @sc_str_eq(ptr ${a}, ptr ${b})`);
            }
            B.line(`store i1 ${t}, ptr ${slot}`);
            break;
          }
          case "bigint": {
            host.declare(`declare zeroext i1 @scr_bigint_eq(ptr, ptr)`);
            const a = host.unionPeek(l.name, def.id);
            const b = host.unionPeek(r.name, def.id);
            const t = B.tmp();
            B.line(`${t} = call zeroext i1 @scr_bigint_eq(ptr ${a}, ptr ${b})`);
            B.line(`store i1 ${t}, ptr ${slot}`);
            break;
          }
          case "i64":
          case "u64": {
            // A native-integer arm compares its 64-bit payload, never the
            // payload slot read as a pointer: a pointer compare truncates the
            // value on wasm32, where 1 and 4294967297 would answer equal.
            const a = host.unionGetI64(l.name);
            const b = host.unionGetI64(r.name);
            const t = B.tmp();
            B.line(`${t} = icmp eq i64 ${a}, ${b}`);
            B.line(`store i1 ${t}, ptr ${slot}`);
            break;
          }
          default: {
            // Ref arms: pointer identity, exactly JS object equality.
            // Function arms compare identity roots (adapters included),
            // and promise arms the identity a promise shares with every
            // conversion of it, as `===` of two promises does.
            const a = host.unionPeek(l.name, def.id);
            const b = host.unionPeek(r.name, def.id);
            const t = B.tmp();
            if (arm.kind === "func") B.line(`${t} = ${closureIdentityEqual(host, a, b)}`);
            else if (arm.kind === "promise") {
              host.declare(`declare zeroext i1 @scr_promise_identity_equal(ptr, ptr)`);
              B.line(`${t} = call zeroext i1 @scr_promise_identity_equal(ptr ${a}, ptr ${b})`);
            } else B.line(`${t} = icmp eq ptr ${a}, ${b} ; ${llvmCommentText(arm.kind)}`);
            B.line(`store i1 ${t}, ptr ${slot}`);
            break;
          }
        }
        B.br(join);
      });
      B.startBlock(join);
      const eq = B.tmp();
      B.line(`${eq} = load i1, ptr ${slot}`);
      if (!e.negated) return { name: eq, type: e.type };
      const t = B.tmp();
      B.line(`${t} = xor i1 ${eq}, true`);
      return { name: t, type: e.type };
    }
    case "unionFuncEq": {
      const inputs = emitBorrowedInputs(host, [e.union, e.func]);
      const u = inputs[0]!,
        f = inputs[1]!;
      const tag = host.unionTag(u.name, e.unionId);
      const tagMatch = B.tmp();
      B.line(`${tagMatch} = icmp eq i32 ${tag}, ${e.tag}`);
      // The payload is a closure only under the function tag; another
      // arm's payload must never be read as one.
      const slot = B.slot();
      B.entryAllocas.push(`${slot} = alloca i1`);
      B.line(`store i1 false, ptr ${slot}`);
      const check = B.newLabel("ufe.c");
      const join = B.newLabel("ufe.j");
      B.condBr(tagMatch, check, join);
      B.startBlock(check);
      const payload = host.unionPeek(u.name, e.unionId);
      const identical = B.tmp();
      B.line(`${identical} = ${closureIdentityEqual(host, payload, f.name)}`);
      B.line(`store i1 ${identical}, ptr ${slot}`);
      B.br(join);
      B.startBlock(join);
      const result = B.tmp();
      B.line(`${result} = load i1, ptr ${slot}`);
      if (!e.negated) return host.own({ name: result, type: e.type });
      const negated = B.tmp();
      B.line(`${negated} = xor i1 ${result}, true`);
      return host.own({ name: negated, type: e.type });
    }
    case "caughtTest": {
      // Kind-tag tests read the snapshot directly; instanceof compares
      // an OBJ payload's vtable preorder against the class's compile-
      // time interval (false for every other payload kind). Box
      // borrowed. SCR_EXC_STR = 3, SCR_EXC_F64 = 1, SCR_EXC_BOOL = 2.
      const c = host.emitReadReceiver(e.value);
      if (e.test === "instanceof") {
        const t = emitCaughtInstanceof(host, c.name, e.className!);
        if (e.negated !== true) return { name: t, type: e.type };
        const n = B.tmp();
        B.line(`${n} = xor i1 ${t}, true`);
        return { name: n, type: e.type };
      }
      if (e.test === "dynamic") {
        // A REF payload whose retain adapter is the dyn adapter (sc_cd's
        // by-reference arm).
        host.declare(`declare ptr @scr_dyn_retain_v(ptr)`);
        const kp = B.tmp(),
          k = B.tmp(),
          isRef = B.tmp(),
          rp = B.tmp(),
          r = B.tmp(),
          isDyn = B.tmp(),
          t = B.tmp();
        B.line(`${kp} = getelementptr inbounds %ScrCaught, ptr ${c.name}, i64 0, i32 1`);
        B.line(`${k} = load i32, ptr ${kp}`);
        B.line(`${isRef} = icmp eq i32 ${k}, 4`);
        B.line(`${rp} = getelementptr inbounds %ScrCaught, ptr ${c.name}, i64 0, i32 5`);
        B.line(`${r} = load ptr, ptr ${rp}`);
        B.line(`${isDyn} = icmp eq ptr ${r}, @scr_dyn_retain_v`);
        B.line(`${t} = and i1 ${isRef}, ${isDyn}`);
        if (e.negated !== true) return { name: t, type: e.type };
        const n = B.tmp();
        B.line(`${n} = xor i1 ${t}, true`);
        return { name: n, type: e.type };
      }
      if (e.test === "object") {
        host.declare(`declare zeroext i1 @scr_caught_is_object(ptr)`);
        const t = B.tmp();
        B.line(`${t} = call zeroext i1 @scr_caught_is_object(ptr ${c.name})`);
        if (e.negated !== true) return { name: t, type: e.type };
        const n = B.tmp();
        B.line(`${n} = xor i1 ${t}, true`);
        return { name: n, type: e.type };
      }
      const tag = { string: 3, number: 1, boolean: 2 }[e.test];
      const kp = B.tmp();
      const k = B.tmp();
      const t = B.tmp();
      B.line(`${kp} = getelementptr inbounds %ScrCaught, ptr ${c.name}, i64 0, i32 1`);
      B.line(`${k} = load i32, ptr ${kp}`);
      B.line(
        `${t} = icmp ${e.negated === true ? "ne" : "eq"} i32 ${k}, ${tag} ; typeof e === "${llvmCommentText(e.test)}"`,
      );
      return { name: t, type: e.type };
    }
    case "caughtCheck": {
      // Checked payload extraction (`e as C`): instanceof match extracts
      // +1, anything else throws the catchable TypeError — the result
      // joins the frame BEFORE the pending check so an unwind releases
      // the NULL dummy harmlessly. Box borrowed.
      const c = host.emitReadReceiver(e.value);
      const target = host.classMetaOf(e.className);
      const display = e.className.startsWith("%") ? e.className.slice(1) : e.className;
      host.declare(
        `declare ptr @scr_caught_check_obj(ptr, ${host.sizeType}, ${host.sizeType}, ptr)`,
      );
      if (target.idInRc) {
        // A REF payload (emitCaughtInstanceof): a match retains it through
        // its adapter; anything else gets the runtime's TypeError from the
        // check against an empty interval.
        const ok = emitCaughtInstanceof(host, c.name, e.className);
        const yes = B.newLabel("caught.cast"),
          no = B.newLabel("caught.cast.fail"),
          join = B.newLabel("caught.cast.done");
        B.condBr(ok, yes, no);
        B.startBlock(yes);
        const payloadSlot = B.tmp(),
          payload = B.tmp(),
          retainSlot = B.tmp(),
          retain = B.tmp(),
          retained = B.tmp();
        B.line(`${payloadSlot} = getelementptr inbounds %ScrCaught, ptr ${c.name}, i64 0, i32 4`);
        B.line(`${payload} = load ptr, ptr ${payloadSlot}`);
        B.line(`${retainSlot} = getelementptr inbounds %ScrCaught, ptr ${c.name}, i64 0, i32 5`);
        B.line(`${retain} = load ptr, ptr ${retainSlot}`);
        B.line(`${retained} = call ptr ${retain}(ptr ${payload})`);
        const fromYes = B.currentLabel();
        B.br(join);
        B.startBlock(no);
        const failed = B.tmp();
        B.line(
          `${failed} = call ptr @scr_caught_check_obj(ptr ${c.name}, ${host.sizeType} 1, ${host.sizeType} 0, ptr ${host.cstr(display)})`,
        );
        const fromNo = B.currentLabel();
        B.br(join);
        B.startBlock(join);
        const t = B.tmp();
        B.line(`${t} = phi ptr [ ${retained}, %${fromYes} ], [ ${failed}, %${fromNo} ]`);
        const out = host.own({ name: t, type: e.type });
        host.emitPendingCheck();
        return out;
      }
      let pre = String(target.pre);
      let post = String(target.post);
      const intervals = classMembershipIntervals(host.classMeta, target.def.name);
      if (intervals.length > 1) {
        // Select a matching interval rather than its bounding range: a
        // different specialization may live in the gaps between them.
        host.declare(
          `declare zeroext i1 @scr_caught_instanceof(ptr, ${host.sizeType}, ${host.sizeType})`,
        );
        pre = "-1";
        post = "-1";
        for (const interval of intervals) {
          const matched = B.tmp();
          const nextPre = B.tmp();
          const nextPost = B.tmp();
          B.line(
            `${matched} = call zeroext i1 @scr_caught_instanceof(ptr ${c.name}, ${host.sizeType} ${interval.pre}, ${host.sizeType} ${interval.post})`,
          );
          B.line(
            `${nextPre} = select i1 ${matched}, ${host.sizeType} ${interval.pre}, ${host.sizeType} ${pre}`,
          );
          B.line(
            `${nextPost} = select i1 ${matched}, ${host.sizeType} ${interval.post}, ${host.sizeType} ${post}`,
          );
          pre = nextPre;
          post = nextPost;
        }
      }
      const t = B.tmp();
      B.line(
        `${t} = call ptr @scr_caught_check_obj(ptr ${c.name}, ${host.sizeType} ${pre}, ${host.sizeType} ${post}, ptr ${host.cstr(display)})`,
      );
      const out = host.own({ name: t, type: e.type });
      host.emitPendingCheck();
      return out;
    }
    case "caughtNarrow": {
      // Extraction where tsc's narrowing proved the matching caughtTest;
      // the guard verifies it (narrow-guards.ts). Scalars read the
      // snapshot's slots, refcounted payloads come out retained (+1). Box
      // borrowed.
      const c = host.emitReadReceiver(e.value);
      if (
        e.type.kind === "f64" ||
        e.type.kind === "bool" ||
        e.type.kind === "string" ||
        e.type.kind === "object"
      )
        emitCaughtNarrowGuard(host, c.name, e.type);
      if (e.type.kind === "f64") {
        const p = B.tmp();
        const v = B.tmp();
        B.line(`${p} = getelementptr inbounds %ScrCaught, ptr ${c.name}, i64 0, i32 2`);
        B.line(`${v} = load double, ptr ${p}`);
        return { name: v, type: e.type };
      }
      if (e.type.kind === "bool") {
        const p = B.tmp();
        const raw = B.tmp();
        const v = B.tmp();
        B.line(`${p} = getelementptr inbounds %ScrCaught, ptr ${c.name}, i64 0, i32 3`);
        B.line(`${raw} = load i8, ptr ${p}`);
        B.line(`${v} = trunc i8 ${raw} to i1`);
        return { name: v, type: e.type };
      }
      const pp = B.tmp();
      const payload = B.tmp();
      B.line(`${pp} = getelementptr inbounds %ScrCaught, ptr ${c.name}, i64 0, i32 4`);
      B.line(`${payload} = load ptr, ptr ${pp}`);
      if (e.type.kind === "string") {
        return host.own({ name: host.retainFrame(payload, e.type), type: e.type });
      }
      if (e.type.kind === "object") {
        // Retain through the snapshot's own entry point (the payload's
        // dynamic class is opaque here — exactly the C's retain_fn call).
        const rp = B.tmp();
        const rf = B.tmp();
        const v = B.tmp();
        B.line(`${rp} = getelementptr inbounds %ScrCaught, ptr ${c.name}, i64 0, i32 5`);
        B.line(`${rf} = load ptr, ptr ${rp}`);
        B.line(`${v} = call ptr ${rf}(ptr ${payload})`);
        return host.own({ name: v, type: e.type });
      }
      throw new LlvmUnsupportedError(`caughtNarrow:${e.type.kind}`, e.loc);
    }
    case "caughtToDyn": {
      // A catch binding flowing into an `unknown` slot: the snapshot's
      // runtime kind converts through the interned helper (+1 fresh
      // tree; never throws). Box borrowed.
      const c = emitBorrowedInput(host, e.value);
      const helper = host.dyn.caughtToDynHelper();
      const t = B.tmp();
      B.line(`${t} = call ptr @${helper}(ptr ${c.name})`);
      return host.own({ name: t, type: e.type });
    }
    default: {
      const _exhaustive: never = e;
      void _exhaustive;
      throw new InternalCompilerError("unreachable");
    }
  }
}

/** `u === v` where one side wraps a unit, bool, or number arm value
 * (`o.flag === true`, `o.n === undefined`): compare the other union's tag
 * and payload directly instead of boxing the plain side. Operands keep
 * their left-to-right evaluation; the union stays borrowed. Null when
 * neither side is such a wrap. */
function emitUnionEqWrappedScalar(
  host: LlvmEmitterContext,
  e: IrExpr & { kind: "unionEq" },
): LlValue | null {
  const B = host.B;
  const def = host.unionsById.get(e.unionId);
  if (!def) return null;
  const scalarWrap = (x: IrExpr): (IrExpr & { kind: "unionWrap" }) | null => {
    if (x.kind !== "unionWrap" || x.unionId !== e.unionId) return null;
    const arm = def.arms[x.tag];
    if (!arm) return null;
    if (isUnitType(arm)) return x;
    // The plain value must not run code that could release the borrowed
    // union: literals and local reads only.
    const v = x.value;
    const pure = v.kind === "boolLit" || v.kind === "numLit" || v.kind === "varRef";
    return pure && (arm.kind === "f64" || arm.kind === "bool") ? x : null;
  };
  const rightWrap = scalarWrap(e.right);
  const leftWrap = rightWrap ? null : scalarWrap(e.left);
  const wrap = rightWrap ?? leftWrap;
  if (!wrap) return null;
  const arm = def.arms[wrap.tag]!;
  let union: LlValue;
  let plain: LlValue | null = null;
  const unionInput = (value: IrExpr): LlValue =>
    host.canStackReceiver(value) ? host.emitReadReceiver(value) : emitBorrowedInput(host, value);
  if (rightWrap) {
    union = unionInput(e.left);
    if (!isUnitType(arm)) plain = host.emitExpr(wrap.value);
  } else {
    if (!isUnitType(arm)) plain = host.emitExpr(wrap.value);
    union = unionInput(e.right);
  }
  const tag = host.unionTag(union.name, e.unionId);
  const tagMatch = B.tmp();
  B.line(`${tagMatch} = icmp eq i32 ${tag}, ${wrap.tag}`);
  let result = tagMatch;
  if (plain) {
    const slot = B.slot();
    B.entryAllocas.push(`${slot} = alloca i1`);
    B.line(`store i1 false, ptr ${slot}`);
    const same = B.newLabel("ueq.s");
    const join = B.newLabel("ueq.j");
    B.condBr(tagMatch, same, join);
    B.startBlock(same);
    const eq = B.tmp();
    if (arm.kind === "f64") {
      const v = host.unionGetF64(union.name);
      if (e.sameValue) {
        host.declare(`declare zeroext i1 @scr_num_same_value(double, double)`);
        B.line(`${eq} = call zeroext i1 @scr_num_same_value(double ${v}, double ${plain.name})`);
      } else {
        B.line(`${eq} = fcmp oeq double ${v}, ${plain.name}`);
      }
    } else {
      const v = host.unionGetBool(union.name);
      B.line(`${eq} = icmp eq i1 ${v}, ${plain.name}`);
    }
    B.line(`store i1 ${eq}, ptr ${slot}`);
    B.br(join);
    B.startBlock(join);
    result = B.tmp();
    B.line(`${result} = load i1, ptr ${slot}`);
  }
  if (!e.negated) return { name: result, type: e.type };
  const negated = B.tmp();
  B.line(`${negated} = xor i1 ${result}, true`);
  return { name: negated, type: e.type };
}

/** The text of a string literal wrapped into a union, or null. */
function wrappedStringLiteral(e: IrExpr): string | null {
  return e.kind === "unionWrap" && e.value.kind === "strLit" ? e.value.value : null;
}

/** Object.prototype member names whose constant-key dynamic reads fall back
 * to the inherited member (runtime-features.ts links the unit). */
export const INHERITED_OBJECT_MEMBERS: ReadonlySet<string> = new Set([
  "constructor",
  "valueOf",
  "toString",
  "hasOwnProperty",
  "propertyIsEnumerable",
  "isPrototypeOf",
]);

/** EventEmitter methods that register their second argument as a listener. */
const LISTENER_METHODS: ReadonlySet<string> = new Set([
  "on",
  "once",
  "addListener",
  "prependListener",
  "prependOnceListener",
]);

/** The closure type of `recv.on("message", listener)` and the other
 * listener registrations with a typed closure for the 'message' event, or
 * null. */
function messageListenerArg(e: ExprOf<"dynInvoke">): (IrType & { kind: "func" }) | null {
  if (!LISTENER_METHODS.has(e.method) || e.args.length !== 2) return null;
  const [event, listener] = e.args;
  if (event?.kind !== "dynFrom" || event.value.kind !== "strLit" || event.value.value !== "message")
    return null;
  if (listener?.kind !== "dynFrom" || listener.value.type.kind !== "func") return null;
  return listener.value.type;
}

/** Whether a dynCall or dynInvoke site of the current function tests its
 * callee for a jsval entry (emitJsvalArgumentsCall): dynamic-tier code of
 * a module with closure jsval bodies, on targets with jsval words. */
function jsEntrySites(host: LlvmEmitterContext): boolean {
  return (
    host.jsEntries &&
    jsImmediates(host) &&
    host.fnByName.get(host.currentFunctionName)?.tier === "dynamic"
  );
}

/** A call of the function value `callee` (null for a site without one)
 * with `args`, which may include jsval words (ir/jsval.ts). With `fast`,
 * a callee boxed from a closure with a jsval body (ScrDyn.v.fn.js, +72)
 * takes the arguments as words, a dyn argument under the cell tag, with
 * `receiver` bound as `this` around the call. Every other call goes
 * through `slow`, which takes an array of dyn arguments: the words boxed
 * for it and released after it. Returns the owned dyn result (null on
 * the slow path with an exception pending). */
function emitJsvalArgumentsCall(
  host: LlvmEmitterContext,
  callee: string | null,
  receiver: string,
  args: readonly LlValue[],
  fast: boolean,
  slow: (argsPtr: string) => string,
): string {
  const B = host.B;
  const n = args.length;
  const result = B.slot();
  B.entryAllocas.push(`${result} = alloca ptr`);
  const lSlow = B.newLabel("jse.slow");
  const lJoin = B.newLabel("jse.join");
  if (fast && callee !== null) {
    let words = "null";
    if (n > 0) {
      words = B.slot();
      B.entryAllocas.push(`${words} = alloca [${n} x ptr]`);
      args.forEach((a, i) => {
        let word = a.name;
        if (a.type.kind !== "jsval") {
          const bits = B.tmp();
          const tagged = B.tmp();
          word = B.tmp();
          B.line(`${bits} = ptrtoint ptr ${a.name} to i64`);
          B.line(`${tagged} = or i64 ${bits}, ${JS_BITS.cellTag}`);
          B.line(`${word} = inttoptr i64 ${tagged} to ptr`);
        }
        const p = B.tmp();
        B.line(`${p} = getelementptr inbounds [${n} x ptr], ptr ${words}, i64 0, i64 ${i}`);
        B.line(`store ptr ${word}, ptr ${p}`);
      });
    }
    const lKind = B.newLabel("jse.kind");
    const lFn = B.newLabel("jse.fn");
    const lEntry = B.newLabel("jse.entry");
    const present = B.tmp();
    B.line(`${present} = icmp ne ptr ${callee}, null`);
    B.condBr(present, lKind, lSlow);
    B.startBlock(lKind);
    const kindPtr = B.tmp();
    const kind = B.tmp();
    const isFn = B.tmp();
    B.line(`${kindPtr} = getelementptr inbounds i8, ptr ${callee}, i64 8`);
    B.line(`${kind} = load i32, ptr ${kindPtr}`);
    B.line(`${isFn} = icmp eq i32 ${kind}, ${DYN_KIND.FUNC}`);
    B.condBr(isFn, lFn, lSlow);
    B.startBlock(lFn);
    const entryPtr = B.tmp();
    const entry = B.tmp();
    const hasEntry = B.tmp();
    B.line(`${entryPtr} = getelementptr inbounds i8, ptr ${callee}, i64 72 ; ->v.fn.js`);
    B.line(`${entry} = load ptr, ptr ${entryPtr}`);
    B.line(`${hasEntry} = icmp ne ptr ${entry}, null`);
    B.condBr(hasEntry, lEntry, lSlow);
    B.startBlock(lEntry);
    const cloPtr = B.tmp();
    const clo = B.tmp();
    const word = B.tmp();
    const value = B.tmp();
    host.declare("declare void @scr_dyn_this_push_dyn(ptr)");
    host.declare("declare void @scr_dyn_this_pop()");
    host.declare("declare ptr @scr_js_to_dyn(ptr)");
    B.line(`${cloPtr} = getelementptr inbounds i8, ptr ${callee}, i64 16 ; ->v.fn.clo`);
    B.line(`${clo} = load ptr, ptr ${cloPtr}`);
    B.line(`call void @scr_dyn_this_push_dyn(ptr ${receiver})`);
    B.line(`${word} = call ptr ${entry}(ptr ${clo}, ptr ${words}, ${host.sizeType} ${n})`);
    B.line("call void @scr_dyn_this_pop()");
    B.line(`${value} = call ptr @scr_js_to_dyn(ptr ${word})`);
    B.line(`store ptr ${value}, ptr ${result}`);
    B.br(lJoin);
  } else {
    B.br(lSlow);
  }
  B.startBlock(lSlow);
  let cells = "null";
  const boxed: string[] = [];
  if (n > 0) {
    cells = B.slot();
    B.entryAllocas.push(`${cells} = alloca [${n} x ptr]`);
    args.forEach((a, i) => {
      let cell = a.name;
      if (a.type.kind === "jsval") {
        host.declare("declare ptr @scr_js_to_dyn_borrow(ptr)");
        cell = B.tmp();
        B.line(`${cell} = call ptr @scr_js_to_dyn_borrow(ptr ${a.name})`);
        boxed.push(cell);
      }
      const p = B.tmp();
      B.line(`${p} = getelementptr inbounds [${n} x ptr], ptr ${cells}, i64 0, i64 ${i}`);
      B.line(`store ptr ${cell}, ptr ${p}`);
    });
  }
  const r = slow(cells);
  for (const cell of boxed) B.line(`call void ${releaseSym(host.shapeHost, DYN)}(ptr ${cell})`);
  B.line(`store ptr ${r}, ptr ${result}`);
  B.br(lJoin);
  B.startBlock(lJoin);
  const out = B.tmp();
  B.line(`${out} = load ptr, ptr ${result}`);
  return out;
}

/** A dynInvoke's callee spelling for the runtime's error texts. */
function dynInvokeCalleeName(host: LlvmEmitterContext, e: ExprOf<"dynInvoke">): string {
  if (e.calleeNameValue === undefined) return host.cstr(e.calleeName);
  const value = emitBorrowedInput(host, e.calleeNameValue);
  const name = host.B.tmp();
  host.B.line(`${name} = getelementptr inbounds %ScrStr, ptr ${value.name}, i32 1`);
  return name;
}

/** `v === undefined`, `v === null` and `v == null` of a jsval the jsval pass
 * converted for the test (`js.toDyn(word)`, as a dynamic-tier property read
 * leaves it): the word answers without the dyn node the conversion would
 * build for an immediate (scr_js_to_dyn). The unit's own word answers true,
 * a cell answers by its node's kind (js.fromDyn tags any node, the unit
 * nodes included), and every other word is a number, a string, a bigint or
 * another immediate. Null for any other test or operand. */
function emitJsvalUnitTest(host: LlvmEmitterContext, e: ExprOf<"dynTest">): LlValue | null {
  if (e.test !== "undefined" && e.test !== "null" && e.test !== "nullish") return null;
  if (!jsImmediates(host)) return null;
  const value = e.value;
  if (value.kind !== "libCall" || value.fn !== "js.toDyn" || value.args.length !== 1) return null;
  const operand = value.args[0]!;
  if (operand.type.kind !== "jsval") return null;
  const B = host.B;
  const word = host.emitExpr(operand).name;
  const units =
    e.test === "undefined"
      ? [JS_BITS.undefined]
      : e.test === "null"
        ? [JS_BITS.null]
        : [JS_BITS.undefined, JS_BITS.null];
  const kinds =
    e.test === "undefined"
      ? [DYN_KIND.UNDEF]
      : e.test === "null"
        ? [DYN_KIND.NULL]
        : [DYN_KIND.UNDEF, DYN_KIND.NULL];
  const bits = B.tmp();
  B.line(`${bits} = ptrtoint ptr ${word} to i64`);
  let unit = "";
  for (const u of units) {
    const c = B.tmp();
    B.line(`${c} = icmp eq i64 ${bits}, ${u}`);
    if (unit === "") {
      unit = c;
    } else {
      const o = B.tmp();
      B.line(`${o} = or i1 ${unit}, ${c}`);
      unit = o;
    }
  }
  const tag = B.tmp();
  const isCell = B.tmp();
  B.line(`${tag} = lshr i64 ${bits}, 48`);
  B.line(`${isCell} = icmp eq i64 ${tag}, ${JS_TAGS.cell}`);
  const from = B.currentLabel();
  const cellBlock = B.newLabel("dtu.c");
  const done = B.newLabel("dtu.j");
  B.condBr(isCell, cellBlock, done);
  B.startBlock(cellBlock);
  const address = B.tmp();
  const cell = B.tmp();
  B.line(`${address} = and i64 ${bits}, ${JS_BITS.payloadMask}`);
  B.line(`${cell} = inttoptr i64 ${address} to ptr`);
  const kind = host.dynKind(cell);
  let cellUnit = "";
  for (const k of kinds) {
    const c = B.tmp();
    B.line(`${c} = icmp eq i32 ${kind}, ${k}`);
    if (cellUnit === "") {
      cellUnit = c;
    } else {
      const o = B.tmp();
      B.line(`${o} = or i1 ${cellUnit}, ${c}`);
      cellUnit = o;
    }
  }
  const cellEnd = B.currentLabel();
  B.br(done);
  B.startBlock(done);
  const test = B.tmp();
  B.line(`${test} = phi i1 [ ${unit}, %${from} ], [ ${cellUnit}, %${cellEnd} ]`);
  if (!e.negated) return { name: test, type: e.type };
  const neg = B.tmp();
  B.line(`${neg} = xor i1 ${test}, true`);
  return { name: neg, type: e.type };
}
