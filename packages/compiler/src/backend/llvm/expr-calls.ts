/* Focused LLVM expression emission extracted from emitter.ts. */
import { arrayClassDescriptor } from "./classes.js";
import { InternalCompilerError } from "../../errors.js";
import { newValueMayThrow } from "../../ir/analysis.js";
import {
  DYN,
  funcHiddenParamCount,
  isDynTypedRefType,
  isFfiCallbackParam,
  isFfiContextParam,
  isFfiReleaseParam,
  isRefCounted,
  typeEquals,
  typeKey,
  type IrExpr,
  type IrFunction,
  classValueConstructor,
  type IrType,
} from "../../ir/ir.js";
import { DYN_KIND } from "./dyn.js";
import { liveRefView } from "./expr-stream-bridges.js";
import { arrElemInit, arrOps, typedRefConstructor, traceArg, vAdapters } from "./shapes.js";
import { INT32_ABI_SUFFIX, SCALAR_UNION_RESULT } from "./int32-abi.js";
import { dispatchesCall, INTEGER_DISPATCH_SUFFIX } from "./integer-clones.js";
import {
  canStackObject,
  emitStackObject,
  frameClass,
  type StackObjectSource,
} from "./stack-objects.js";
import { collectFfiRetainedOps, parseFfiCallbackKey } from "../ffi-callbacks.js";
import {
  mangleAsyncAdoptCall,
  mangleAsyncAwaitCall,
  mangleAsyncInlineAwaitCall,
  mangleBorrowedFunction,
  mangleBorrowingWrapper,
  mangleClassNew,
  mangleClassRetain,
  mangleClassStruct,
  mangleFnClosure,
  mangleFunction,
  mangleVtStruct,
  mangleAsyncDirectSpawn,
} from "../mangle.js";
import {
  classEnvironmentIndex,
  classIdVtLines,
  classStructSym,
  vtEntriesFor,
  type LlClassMeta,
} from "./classes.js";
import { LlvmUnsupportedError } from "./unsupported.js";
import type { LlvmEmitterContext, ExprOf, LlValue } from "./expr-context.js";
import {
  llvmCommentText,
  CLOSURE_KIND,
  f64Lit,
  ffiNativeTypeLl,
  ffiNativeParamLl,
  ffiNativeReturnLl,
  SCR_ARR_FIELD,
} from "./common.js";
import { canStackUnion, emitStackUnion } from "./stack-unions.js";
import { emitStackRecordKeyGet, scalarRecordKeyGet } from "./expr-records.js";
import { emitCallArrayRead } from "./local-array-reads.js";
import { emitScalarOptional, isScalarOptionalSource } from "./local-union-storage.js";
import { emitStackMapRead } from "./map-read-lifetimes.js";
import {
  borrowableInputs,
  emitBorrowedInput,
  emitBorrowedInputs,
  inputSuffixWrites,
} from "./borrowed-inputs.js";
import type { Writes } from "./reference-writes.js";
import { capsuleCallSite, emitCapsuleCall, emitJsIcCall, jsIcSiteOf } from "./js-ic.js";
import { emitClassMembership, emitDowncastGuard } from "./narrow-guards.js";
import { registerContentReplay } from "./emit-journal.js";
import { exactInteger } from "./integer-values.js";
import { libHostStateDecl } from "./lib-host-state.js";

/** The i32 whose bits are a number's ToInt32 (and so its ToUint32) result,
 * for a number proven to be an exact integer: JS reduces such a value to
 * its low 32 bits, so the language conversion is a truncation, not the
 * runtime's bit-clearing helper. Null when the value may be fractional,
 * NaN, an infinity or -0, where only scr_bit_or/scr_bit_ushr is exact. */
function provenInt32Bits(host: LlvmEmitterContext, value: LlValue, expr: IrExpr): string | null {
  const integer = exactInteger(host, value, expr);
  if (integer === null) return null;
  if (integer.type === "i32") return integer.name;
  const bits = host.B.tmp();
  host.B.line(`${bits} = trunc i64 ${integer.name} to i32`);
  return bits;
}

/** An identity array conversion (IR arrayRetype): every element of the
 * source array already is the arm `tag` of union `unionId`, so where the
 * union's values are the arm pointers themselves and the two arrays keep
 * identical element slots and cycle capability, the very same array is the
 * result — the erased cast Node.js performs — and its element ops become
 * the union's shape dispatch, so an arm written through that view releases
 * correctly. Every other case calls the fallback helper and copies. */
export function emitArrayRetype(
  host: LlvmEmitterContext,
  e: IrExpr & { kind: "arrayRetype" },
): LlValue {
  const src = e.value;
  const to = e.type;
  const arms = host.unionsById.get(e.unionId)?.arms;
  const toElem = to.kind === "array" ? to.elem : null;
  let share = false;
  if (src.type.kind === "array" && toElem !== null && host.nullableUnions.get(e.unionId)) {
    const from = src.type.elem;
    const arm = arms?.[e.tag];
    share =
      arm !== undefined &&
      typeEquals(arm, from) &&
      // One reference storage kind: a compact class array is never a
      // record union's array.
      arrElemInit(host.shapeHost, from).kind === arrElemInit(host.shapeHost, toElem).kind &&
      // The array's cycle capability is fixed at allocation, so the union
      // and the element type must agree on whether elements carry a cycle
      // header.
      (traceArg(host.shapeHost, from) === null) === (traceArg(host.shapeHost, toElem) === null);
  }
  if (!share || toElem === null)
    return emitCallExpr(host, {
      kind: "call",
      callee: e.fallback,
      args: [src],
      type: to,
      loc: e.loc,
    });
  const value = host.emitExpr(src);
  host.declare(`declare void @scr_arr_retype_ops(ptr, ptr)`);
  host.B.line(
    `call void @scr_arr_retype_ops(ptr ${value.name}, ptr ${arrOps(host.shapeHost, toElem)})`,
  );
  return host.own({ name: host.retainHeap(value.name, src.type), type: to });
}

export function emitCallExpr(
  host: LlvmEmitterContext,
  e: ExprOf<
    | "call"
    | "ffiCall"
    | "closure"
    | "viewOf"
    | "viewSource"
    | "callValue"
    | "selfRef"
    | "new"
    | "classRef"
    | "newValue"
    | "instanceOfValue"
    | "promiseVoidWiden"
    | "upcast"
    | "downcast"
    | "instanceOf"
    | "virtualCall"
  >,
  awaitEntry: false | "await" | "adopt" | "inline" | "direct" = false,
  /** A projection consumes a scalar union result (Int32Abi.union): answer
   * a private stack box instead of a heap box. */
  stackResult = false,
  /** The frame storage a result-slot entry (record-results.ts) writes:
   * passed after the call's own arguments. */
  resultSlot?: LlValue,
  /** The slow path of a numeric index read: emit the helper call itself. */
  plainCall = false,
): LlValue {
  const B = host.B;
  switch (e.kind) {
    case "call": {
      const callee = host.fnByName.get(e.callee);
      if (!callee) throw new InternalCompilerError(`llvm emitter bug: unknown callee ${e.callee}`);
      if (!plainCall && !awaitEntry && !resultSlot && !stackResult) {
        // A property helper called from dynamic-tier code is an inline
        // cache site (two-tier design S4).
        const site = jsIcSiteOf(host, e);
        if (site) return emitJsIcCall(host, e, callee, site);
        // So is a method dispatch helper whose class branches a capsule
        // receiver can call directly.
        const capsuleCalls = capsuleCallSite(host, e, callee);
        if (capsuleCalls) return emitCapsuleCall(host, e, callee, capsuleCalls);
      }
      if (callee.fastRead === "index" && !plainCall && !awaitEntry && !resultSlot) {
        const indexed = emitNumericIndexRead(host, e, callee);
        if (indexed) return indexed;
      }
      if (callee.captures !== undefined)
        throw new InternalCompilerError(
          `llvm emitter bug: direct call to lifted function ${e.callee}`,
        );
      const borrowed = host.callLifetimes.borrowed.get(e.callee);
      const projected = host.callLifetimes.parameters.get(e.callee);
      const inputs = borrowed
        ? borrowableInputs(
            host,
            e.args,
            host.referenceEffects.functions.has(e.callee),
            host.referenceWrites?.summary(e.callee),
          )
        : [];
      // Borrowed snapshots live through this call, not through the whole
      // enclosing expression. Otherwise a large initializer accumulates
      // owners and repeats their cleanup at every later throwing call.
      if (borrowed) host.frames.push([]);
      let suffixes: Writes[] | undefined;
      const args = e.args.map((a, index) => {
        // A fresh instance of a frame class that the parameter keeps in the
        // callee's frame (frame-escapes.ts) is built in the caller's frame;
        // the call's statement frame releases its reference fields.
        if (
          a.kind === "new" &&
          host.frameEscapes?.parameterStays(e.callee, index) === true &&
          frameClass(host, a.className)
        ) {
          const value = emitStackObject(host, a as StackObjectSource, (fields) => {
            for (const field of fields) host.ownSlot(field.ptr, field.type);
          });
          return host.markImmortal(value);
        }
        if (borrowed?.has(index)) {
          // A heap-borrowing helper may retain or return its argument.
          // Only projection-only parameters may see an unowned stack box,
          // including when one IR expression is shared by two positions.
          if (projected?.has(index)) {
            const callback = host.stackCallbacks.emit(host, a);
            if (callback) return callback;
            const read = host.callArrayReads.get(a);
            if (read) {
              suffixes ??= inputSuffixWrites(
                host,
                e.args,
                host.referenceWrites?.summary(e.callee) ?? null,
              );
              const lend =
                !read.borrow &&
                index < suffixes.length &&
                host.unwrittenCallArrayRead(read, suffixes[index]!);
              return emitCallArrayRead(host, lend ? { ...read, borrow: true } : read);
            }
            const mapRead = host.mapReadLifetimes.arguments.get(a);
            if (mapRead) {
              const result = emitStackMapRead(host, mapRead);
              if (result.owner) host.ownSlot(result.owner.slot, result.owner.type);
              return result.value;
            }
            if (canStackUnion(a, host.boxedUnionsById)) return emitStackUnion(host, a).value;
            if (
              (a.kind === "optChain" ||
                a.kind === "nullish" ||
                a.kind === "logical" ||
                a.kind === "ternary" ||
                a.kind === "arrIntrinsic") &&
              isScalarOptionalSource(a, host.unionSources)
            )
              return emitScalarOptional(host, a);
            if (a.kind === "call" && host.scalarResultCall(a))
              return emitCallExpr(host, a, false, true);
            if (host.stackObjects && canStackObject(host, a))
              return emitStackObject(host, a, (fields) => {
                for (const field of fields) host.ownSlot(field.ptr, field.type);
              });
            if (host.nullableFieldGet(a))
              return { name: host.emitOwnedNullableStack(a).box, type: a.type };
            // An inline union field read copies its tag and bits.
            if (host.inlineFieldGet(a)) return host.emitReadReceiver(a);
            // A scalar keyed record read writes its tag and bits.
            if (a.kind === "recordKeyGet" && scalarRecordKeyGet(host, a))
              return { name: emitStackRecordKeyGet(host, a), type: a.type };
          }
          if (inputs[index]) return host.emitReadReceiver(a);
        }
        return host.emitExpr(a);
      });
      if (resultSlot) args.push(resultSlot);
      // A borrowed parameter's owned argument stays in the caller frame.
      // This also preserves snapshots when a later argument mutates its
      // source, and releases earlier arguments if evaluation throws.
      args.forEach((a, index) => {
        if (!borrowed?.has(index)) host.toFrame(a);
      });
      const abi = awaitEntry ? undefined : host.int32Abis.get(e.callee);
      const argList = args
        .map((a, i) =>
          abi?.params[i]
            ? `i32 ${host.int32Argument(a, e.args[i]!)}`
            : `${host.llType(callee.params[i]!.type)} ${a.name}`,
        )
        .join(", ");
      if (awaitEntry === "direct") {
        // A stackless coroutine's await of a stackless callee: the spawn
        // returns the callee's fiber record (emitCoroDirectAwait).
        host.directAwaitCallees.add(e.callee);
        const record = B.tmp();
        B.line(`${record} = call ptr @${mangleAsyncDirectSpawn(e.callee)}(${argList})`);
        return { name: record, type: callee.returnType };
      }
      if (awaitEntry === "inline") {
        // A stackless coroutine's await of a fiberless callee: the entry
        // runs the body in place and leaves a throw pending; the enclosing
        // await takes the turn and tests (emitCoroInlineAwait).
        host.inlineAwaitCallees.add(e.callee);
        const awaited = callee.returnType;
        const entry = `@${mangleAsyncInlineAwaitCall(e.callee)}`;
        if (awaited.kind === "void") {
          B.line(`call void ${entry}(${argList})`);
          return { name: "", type: awaited };
        }
        const t = B.tmp();
        B.line(`${t} = call ${host.llType(awaited)} ${entry}(${argList})`);
        return host.own({ name: t, type: awaited });
      }
      if (awaitEntry) {
        // The enclosing await routes this call through the callee's
        // await-call entry: the result is the awaited value, and the
        // await's rejection re-throw is the pending check. An adopting
        // entry (`return f(...)`) also takes the adoption's then-job turn.
        const adopt = awaitEntry === "adopt";
        (adopt ? host.adoptCallees : host.awaitCallees).add(e.callee);
        const awaited = callee.returnType;
        const entry = `@${adopt ? mangleAsyncAdoptCall(e.callee) : mangleAsyncAwaitCall(e.callee)}`;
        if (awaited.kind === "void") {
          B.line(`call void ${entry}(${argList})`);
          host.emitPendingCheck();
          return { name: "", type: awaited };
        }
        const t = B.tmp();
        B.line(`${t} = call ${host.llType(awaited)} ${entry}(${argList})`);
        const out = host.own({ name: t, type: awaited });
        host.emitPendingCheck();
        return out;
      }
      // Async callee: the spawn wrapper runs the body eagerly to its
      // first suspension and returns the promise (+1). The call itself
      // never unwinds — rejections surface at await (computeMayThrow's
      // async exclusion).
      // Callers outside a recursive integer-clone member's recursion enter
      // its dispatcher (integer-clones.ts), which has the signature of the
      // entry it replaces (ordinary or borrowed, double or i32).
      const dispatch = dispatchesCall(host.integerClones, host.currentFunctionName, e.callee)
        ? INTEGER_DISPATCH_SUFFIX
        : "";
      const target = `@${borrowed ? mangleBorrowedFunction(e.callee) : host.callTarget(e.callee)}${abi ? INT32_ABI_SUFFIX : ""}${dispatch}`;
      // A call of an unwinding-ABI callee is an invoke (emitDirectCall):
      // its landing pad unwinds, so no pending check follows it.
      if (e.type.kind === "void") {
        const invoked = host.emitDirectCall(`call void ${target}(${argList})`, e.callee);
        if (!invoked && host.mayThrow.has(e.callee)) host.emitPendingCheck();
        if (borrowed) host.releaseTemps(host.frames.pop()!);
        return { name: "", type: e.type };
      }
      const t = B.tmp();
      if (abi?.union) {
        const invoked = host.emitDirectCall(
          `${t} = call ${SCALAR_UNION_RESULT} ${target}(${argList})`,
          e.callee,
        );
        if (!invoked && host.mayThrow.has(e.callee)) host.emitPendingCheck();
        if (borrowed) host.releaseTemps(host.frames.pop()!);
        if (stackResult) return host.stackScalarUnion(t, e.type);
        return host.own({ name: host.boxScalarUnion(t, e.type), type: e.type });
      }
      if (abi?.result) {
        const invoked = host.emitDirectCall(`${t} = call i32 ${target}(${argList})`, e.callee);
        const out = host.int32Result(t, e.type);
        if (!invoked && host.mayThrow.has(e.callee)) host.emitPendingCheck(out);
        if (borrowed) host.releaseTemps(host.frames.pop()!);
        return out;
      }
      const invoked = host.emitDirectCall(
        `${t} = call ${host.llType(e.type)} ${target}(${argList})`,
        e.callee,
      );
      let out: LlValue;
      if (borrowed && host.borrowedReturns.has(e.callee)) {
        // A borrowed-return body hands back +0 (a null dummy when it threw):
        // test the exception first, then own the result before the
        // argument snapshots that keep it reachable are released.
        if (!invoked && host.mayThrow.has(e.callee)) host.emitPendingCheck();
        out = host.own({ name: host.retainFrame(t, e.type), type: e.type });
      } else {
        out = host.own({ name: t, type: e.type });
        if (!invoked && host.mayThrow.has(e.callee)) host.emitPendingCheck(out);
      }
      if (borrowed) {
        host.toFrame(out);
        host.releaseTemps(host.frames.pop()!);
        return host.own(out);
      }
      return out;
    }
    case "ffiCall": {
      // LIBRARY mode: every ffiCall is a profile-declared host-callback
      // channel (the library lane loads no native-FFI manifest). Wasm
      // calls named imports; native libraries fetch
      // the slot's registered pointer — scr_library_cb_require delivers
      // the channel's trap constant through the funnel (SC4025) when the
      // host never registered — then brackets the typed indirect call,
      // opaque context first. The bracket makes callback-time ABI re-entry
      // a deterministic SC4026 trap. Marshalling matches the native ffiCall's value
      // classes exactly; the host cannot raise a scriptc exception, so
      // no pending check follows.
      const libCb = host.mod.lib?.callbacks?.find((c) => c.name === e.import);
      if (libCb !== undefined) {
        const cbArgs = e.args.map((arg) => host.emitExpr(arg));
        const natTypes: string[] = [];
        const natArgs: string[] = [];
        libCb.params.forEach((cls, i) => {
          const arg = cbArgs[i]!;
          const argExpr = e.args[i]!;
          switch (cls) {
            case "f64":
              natTypes.push("double");
              natArgs.push(`double ${arg.name}`);
              break;
            case "bool": {
              const widened = B.tmp();
              B.line(`${widened} = zext i1 ${arg.name} to i8`);
              natTypes.push("i8");
              natArgs.push(`i8 ${widened}`);
              break;
            }
            case "u8":
            case "u32": {
              const bits = provenInt32Bits(host, arg, argExpr);
              if (bits !== null) {
                // A proven whole number: ToUint32 is its low 32 bits.
                if (cls === "u8") {
                  const asU8 = B.tmp();
                  B.line(`${asU8} = trunc i32 ${bits} to i8`);
                  natTypes.push("i8");
                  natArgs.push(`i8 ${asU8}`);
                } else {
                  natTypes.push("i32");
                  natArgs.push(`i32 ${bits}`);
                }
                break;
              }
              host.declare(`declare double @scr_bit_ushr(double, double)`);
              const asDouble = B.tmp();
              const asU32 = B.tmp();
              B.line(
                `${asDouble} = call double @scr_bit_ushr(double ${arg.name}, double ${f64Lit(0)})`,
              );
              B.line(`${asU32} = fptoui double ${asDouble} to i32`);
              if (cls === "u8") {
                const asU8 = B.tmp();
                B.line(`${asU8} = trunc i32 ${asU32} to i8`);
                natTypes.push("i8");
                natArgs.push(`i8 ${asU8}`);
              } else {
                natTypes.push("i32");
                natArgs.push(`i32 ${asU32}`);
              }
              break;
            }
            case "i32": {
              const bits = provenInt32Bits(host, arg, argExpr);
              if (bits !== null) {
                // A proven whole number: ToInt32 is its low 32 bits.
                natTypes.push("i32");
                natArgs.push(`i32 ${bits}`);
                break;
              }
              host.declare(`declare double @scr_bit_or(double, double)`);
              const asDouble = B.tmp();
              const asI32 = B.tmp();
              B.line(
                `${asDouble} = call double @scr_bit_or(double ${arg.name}, double ${f64Lit(0)})`,
              );
              B.line(`${asI32} = fptosi double ${asDouble} to i32`);
              natTypes.push("i32");
              natArgs.push(`i32 ${asI32}`);
              break;
            }
            case "string": {
              const lenPtr = B.tmp();
              const len = B.tmp();
              const data = B.tmp();
              B.line(`${lenPtr} = getelementptr inbounds %ScrStr, ptr ${arg.name}, i64 0, i32 1`);
              B.line(`${len} = load ${host.sizeType}, ptr ${lenPtr}`);
              B.line(
                `${data} = getelementptr inbounds i8, ptr ${arg.name}, i64 ${host.abiOffset(24, 12)}`,
              );
              natTypes.push("ptr", host.sizeType);
              natArgs.push(`ptr ${data}`, `${host.sizeType} ${len}`);
              break;
            }
            case "cstring": {
              // The string's own NUL-terminated data, after the check that
              // it holds no U+0000 (a C string cannot carry one).
              host.declare(`declare ptr @scr_library_cstr_arg(ptr)`);
              const data = B.tmp();
              B.line(`${data} = call ptr @scr_library_cstr_arg(ptr ${arg.name})`);
              natTypes.push("ptr");
              natArgs.push(`ptr ${data}`);
              break;
            }
            case "bytes": {
              const lenPtr = B.tmp();
              const len = B.tmp();
              const dataPtr = B.tmp();
              const data = B.tmp();
              B.line(
                `${lenPtr} = getelementptr inbounds i8, ptr ${arg.name}, i64 ${host.abiOffset(8, 4)}`,
              );
              B.line(`${len} = load ${host.sizeType}, ptr ${lenPtr}`);
              B.line(
                `${dataPtr} = getelementptr inbounds i8, ptr ${arg.name}, i64 ${host.abiOffset(24, 12)}`,
              );
              B.line(`${data} = load ptr, ptr ${dataPtr}`);
              natTypes.push("ptr", host.sizeType);
              natArgs.push(`ptr ${data}`, `${host.sizeType} ${len}`);
              break;
            }
          }
        });
        const retTy = ffiNativeTypeLl(libCb.returns);
        let fn: string;
        let depthPtr: string | null = null;
        if (host.wasi) {
          fn = `@sc_wasm_import_${libCb.slot}`;
          host.declare(
            `declare ${retTy} ${fn}(${natTypes.join(", ")}) "wasm-import-module"="scriptc" "wasm-import-name"="${libCb.name}"`,
          );
          host.declare(`declare void @scr_library_callback_begin()`);
          host.declare(`declare void @scr_library_callback_end()`);
        } else {
          // One address for the channel pair and the depth bracket: load the
          // registered fn, trap with the call site's SC4025 constant when it
          // is still NULL (scr_library_cb_require's contract), load the ctx,
          // and bracket the typed indirect call.
          host.declare(libHostStateDecl(host.mod.lib?.threadInstances === true));
          host.declare(`declare void @scr_trap(ptr)`);
          const fnSlot = B.tmp();
          B.line(
            `${fnSlot} = getelementptr inbounds %ScrLibHostState, ptr @scr_library_host_state, i64 0, i32 0, i64 ${libCb.slot}`,
          );
          fn = B.tmp();
          B.line(`${fn} = load ptr, ptr ${fnSlot}`);
          const missing = B.tmp();
          B.line(`${missing} = icmp eq ptr ${fn}, null`);
          const miss = B.newLabel("lib.cb.missing");
          const live = B.newLabel("lib.cb.live");
          B.condBr(missing, miss, live);
          B.startBlock(miss);
          B.line(`call void @scr_trap(ptr @sc_lib_cb_trap_${libCb.slot})`);
          B.terminate(`unreachable`);
          B.startBlock(live);
          const ctxSlot = B.tmp();
          B.line(
            `${ctxSlot} = getelementptr inbounds %ScrLibHostState, ptr @scr_library_host_state, i64 0, i32 1, i64 ${libCb.slot}`,
          );
          const ctx = B.tmp();
          B.line(`${ctx} = load ptr, ptr ${ctxSlot}`);
          natArgs.unshift(`ptr ${ctx}`);
          depthPtr = B.tmp();
          B.line(
            `${depthPtr} = getelementptr inbounds %ScrLibHostState, ptr @scr_library_host_state, i64 0, i32 2`,
          );
        }
        // The bracket the accessors encoded: the depth counts the active
        // host callback, so an ABI entry attempted from inside one traps
        // SC4026. The decrement needs no zero test here: every path that
        // could clear the counter mid-callback traps without returning.
        const depthStep = (delta: 1 | -1): void => {
          if (depthPtr === null) {
            B.line(`call void @scr_library_callback_${delta === 1 ? "begin" : "end"}()`);
            return;
          }
          const value = B.tmp();
          const next = B.tmp();
          B.line(`${value} = load ${host.sizeType}, ptr ${depthPtr}`);
          B.line(`${next} = ${delta === 1 ? "add" : "sub"} ${host.sizeType} ${value}, 1`);
          B.line(`store ${host.sizeType} ${next}, ptr ${depthPtr}`);
        };
        const call = `call ${retTy} ${fn}(${natArgs.join(", ")})`;
        if (libCb.returns === "void") {
          depthStep(1);
          B.line(call);
          depthStep(-1);
          return { name: "", type: e.type };
        }
        const raw = B.tmp();
        depthStep(1);
        B.line(`${raw} = ${call}`);
        depthStep(-1);
        if (libCb.returns === "f64") return { name: raw, type: e.type };
        if (libCb.returns === "bool") {
          const value = B.tmp();
          B.line(`${value} = icmp ne i8 ${raw}, 0`);
          return { name: value, type: e.type };
        }
        const value = B.tmp();
        const op = libCb.returns === "i32" ? "sitofp" : "uitofp";
        B.line(`${value} = ${op} ${retTy} ${raw} to double`);
        return { name: value, type: e.type };
      }
      const entry = host.ffiByName.get(e.import);
      if (!entry)
        throw new InternalCompilerError(`llvm emitter bug: unknown FFI import ${e.import}`);
      if (entry.callbackOperation) {
        const adapter = host.ffiCallbackAdapter(entry.callbackTarget ?? entry.name, "callback");
        if (entry.callbackOperation === "release") {
          host.declare(`declare void @scr_ffi_release_optional(ptr, ptr)`);
          const callback = B.tmp();
          B.line(`${callback} = load ptr, ptr @${adapter.global}`);
          B.line(`call void @scr_ffi_release_optional(ptr @${adapter.table}, ptr ${callback})`);
          return { name: "", type: e.type };
        }
        const callback = host.emitExpr(e.args[0]!);
        host.declare(`declare void @scr_ffi_retain_slot(ptr, ptr, ptr)`);
        host.declare(`declare void @scr_ffi_commit_slot(ptr, ptr)`);
        host.declare(`declare ptr @scr_bigint_from_pointer(ptr)`);
        B.line(
          `call void @scr_ffi_retain_slot(ptr @${adapter.table}, ptr @${adapter.global}, ptr ${callback.name})`,
        );
        B.line(`call void @scr_ffi_commit_slot(ptr @${adapter.table}, ptr ${callback.name})`);
        const result = B.tmp();
        B.line(`${result} = call ptr @scr_bigint_from_pointer(ptr @${adapter.symbol})`);
        return host.own({ name: result, type: e.type });
      }
      const args = e.args.map((arg) => host.emitExpr(arg));
      const sourceArgs = new Map<number, LlValue>();
      const callbackArgs = new Map<string, LlValue>();
      let sourceIndex = 0;
      entry.params.forEach((param, abiIndex) => {
        if (isFfiContextParam(param)) return;
        const arg = args[sourceIndex++]!;
        sourceArgs.set(abiIndex, arg);
        if (isFfiCallbackParam(param)) callbackArgs.set(param.callback.id, arg);
        if (isFfiReleaseParam(param)) callbackArgs.set(param.callback.release, arg);
      });

      const { registrations: retainedRegistrations, releases: retainedReleases } =
        collectFfiRetainedOps<LlValue>(entry, callbackArgs, (binding, id) =>
          host.ffiCallbackAdapter(binding, id),
        );
      if (retainedRegistrations.length > 0) {
        host.declare(`declare void @scr_ffi_retain(ptr, ptr)`);
        if (retainedRegistrations.some((registration) => registration.global !== null)) {
          host.declare(`declare void @scr_ffi_retain_slot(ptr, ptr, ptr)`);
          host.declare(`declare void @scr_ffi_commit_slot(ptr, ptr)`);
        }
      }
      if (retainedReleases.length > 0) {
        host.declare(`declare void @scr_ffi_require(ptr, ptr)`);
        if (retainedReleases.some((release) => release.foreign)) {
          host.declare(`declare void @scr_ffi_require_foreign(ptr, ptr)`);
        }
      }
      // Pin before registration. Raw retained descriptors are native
      // singletons: the incoming closure is pinned (and an EMPTY slot
      // armed) before the native set call, but a replaced registration
      // stays live and dispatching until the call returns — a native
      // setter may flush the outgoing callback one last time mid-replace.
      // scr_ffi_commit_slot below repoints the slot and retires the
      // superseded pins after the call.
      for (const registration of retainedRegistrations) {
        if (registration.global !== null) {
          B.line(
            `call void @scr_ffi_retain_slot(ptr @${registration.table}, ptr @${registration.global}, ptr ${registration.callback.name})`,
          );
        } else if (registration.foreign) {
          host.declare(`declare void @scr_ffi_retain_foreign(ptr, ptr)`);
          B.line(
            `call void @scr_ffi_retain_foreign(ptr @${registration.table}, ptr ${registration.callback.name})`,
          );
        } else {
          B.line(
            `call void @scr_ffi_retain(ptr @${registration.table}, ptr ${registration.callback.name})`,
          );
        }
      }
      // Validate releases BEFORE the native removal call runs: a bogus
      // release traps without native code observing any side effect. The
      // registration itself is unpinned only after the call returns.
      for (const release of retainedReleases) {
        B.line(
          `call void @scr_ffi_require${release.foreign ? "_foreign" : ""}(ptr @${release.table}, ptr ${release.callback.name})`,
        );
      }

      const rawContexts: { tls: string; previous: string }[] = [];
      for (const param of entry.params) {
        if (!isFfiCallbackParam(param)) continue;
        const adapter = host.ffiCallbackAdapter(entry.name, param.callback.id);
        if (adapter.tls === null) continue;
        const callback = callbackArgs.get(param.callback.id)!;
        const previous = B.tmp();
        B.line(`${previous} = load ptr, ptr @${adapter.tls}`);
        B.line(`store ptr ${callback.name}, ptr @${adapter.tls}`);
        rawContexts.push({ tls: adapter.tls, previous });
      }
      const nativeArgs: string[] = [];
      const nativeParamTypes: string[] = [];
      entry.params.forEach((param, i) => {
        if (isFfiCallbackParam(param)) {
          const adapter = host.ffiCallbackAdapter(entry.name, param.callback.id);
          nativeParamTypes.push("ptr");
          nativeArgs.push(`ptr @${adapter.symbol}`);
          return;
        }
        if (isFfiReleaseParam(param)) {
          const { binding, id } = parseFfiCallbackKey(param.callback.release);
          const adapter = host.ffiCallbackAdapter(binding, id);
          nativeParamTypes.push("ptr");
          nativeArgs.push(`ptr @${adapter.symbol}`);
          return;
        }
        if (isFfiContextParam(param)) {
          const callback = callbackArgs.get(param.context);
          if (!callback)
            throw new InternalCompilerError(
              `llvm emitter bug: FFI context '${param.context}' has no callback arg`,
            );
          nativeParamTypes.push("ptr");
          nativeArgs.push(`ptr ${callback.name}`);
          return;
        }
        const arg = sourceArgs.get(i)!;
        switch (param) {
          case "i64":
          case "u64":
          case "pointer": {
            const ty = ffiNativeTypeLl(param);
            host.declare(`declare ${ty} @scr_bigint_to_${param}(ptr)`);
            const raw = B.tmp();
            B.line(`${raw} = call ${ty} @scr_bigint_to_${param}(ptr ${arg.name})`);
            nativeParamTypes.push(ty);
            nativeArgs.push(`${ty} ${raw}`);
            break;
          }
          case "f64":
            nativeParamTypes.push("double");
            nativeArgs.push(`double ${arg.name}`);
            break;
          case "f32": {
            const value = B.tmp();
            B.line(`${value} = fptrunc double ${arg.name} to float`);
            nativeParamTypes.push("float");
            nativeArgs.push(`float ${value}`);
            break;
          }
          case "bool": {
            const widened = B.tmp();
            B.line(`${widened} = zext i1 ${arg.name} to i8`);
            const nativeParam = ffiNativeParamLl(param, host.ffiExtendNarrowIntegers);
            nativeParamTypes.push(nativeParam);
            nativeArgs.push(`${nativeParam} ${widened}`);
            break;
          }
          case "u8":
          case "i8":
          case "u16":
          case "i16":
          case "u32": {
            host.declare(`declare double @scr_bit_ushr(double, double)`);
            const asDouble = B.tmp();
            const asU32 = B.tmp();
            B.line(
              `${asDouble} = call double @scr_bit_ushr(double ${arg.name}, double ${f64Lit(0)})`,
            );
            B.line(`${asU32} = fptoui double ${asDouble} to i32`);
            if (param !== "u32") {
              const narrow = B.tmp();
              const nativeType = ffiNativeTypeLl(param);
              B.line(`${narrow} = trunc i32 ${asU32} to ${nativeType}`);
              const nativeParam = ffiNativeParamLl(param, host.ffiExtendNarrowIntegers);
              nativeParamTypes.push(nativeParam);
              nativeArgs.push(`${nativeParam} ${narrow}`);
            } else {
              nativeParamTypes.push("i32");
              nativeArgs.push(`i32 ${asU32}`);
            }
            break;
          }
          case "i32": {
            host.declare(`declare double @scr_bit_or(double, double)`);
            const asDouble = B.tmp();
            const asI32 = B.tmp();
            B.line(
              `${asDouble} = call double @scr_bit_or(double ${arg.name}, double ${f64Lit(0)})`,
            );
            B.line(`${asI32} = fptosi double ${asDouble} to i32`);
            nativeParamTypes.push("i32");
            nativeArgs.push(`i32 ${asI32}`);
            break;
          }
          case "string": {
            const lenPtr = B.tmp();
            const len = B.tmp();
            const data = B.tmp();
            B.line(`${lenPtr} = getelementptr inbounds %ScrStr, ptr ${arg.name}, i64 0, i32 1`);
            B.line(`${len} = load ${host.sizeType}, ptr ${lenPtr}`);
            B.line(
              `${data} = getelementptr inbounds i8, ptr ${arg.name}, i64 ${host.abiOffset(24, 12)}`,
            );
            nativeParamTypes.push("ptr", host.sizeType);
            nativeArgs.push(`ptr ${data}`, `${host.sizeType} ${len}`);
            break;
          }
          case "bytes":
          case "mutable-bytes": {
            if (host.mod.workers) {
              host.declare(`declare void @scr_bytes_require_unshared(ptr)`);
              B.line(`call void @scr_bytes_require_unshared(ptr ${arg.name})`);
              host.emitPendingCheck();
            }
            const lenPtr = B.tmp();
            const len = B.tmp();
            const dataPtr = B.tmp();
            const data = B.tmp();
            B.line(
              `${lenPtr} = getelementptr inbounds i8, ptr ${arg.name}, i64 ${host.abiOffset(8, 4)}`,
            );
            B.line(`${len} = load ${host.sizeType}, ptr ${lenPtr}`);
            B.line(
              `${dataPtr} = getelementptr inbounds i8, ptr ${arg.name}, i64 ${host.abiOffset(24, 12)}`,
            );
            B.line(`${data} = load ptr, ptr ${dataPtr}`);
            nativeParamTypes.push("ptr", host.sizeType);
            nativeArgs.push(`ptr ${data}`, `${host.sizeType} ${len}`);
            break;
          }
        }
      });
      const retTy = ffiNativeTypeLl(entry.returns);
      const retAbi = ffiNativeReturnLl(entry.returns, host.ffiExtendNarrowIntegers);
      host.declare(`declare ${retAbi} @${entry.symbol}(${nativeParamTypes.join(", ")})`);
      const call = `call ${retAbi} @${entry.symbol}(${nativeArgs.join(", ")})`;
      const restoreRawContexts = (): void => {
        for (let i = rawContexts.length - 1; i >= 0; i--) {
          const saved = rawContexts[i]!;
          B.line(`store ptr ${saved.previous}, ptr @${saved.tls}`);
        }
      };
      const finishRetainedReleases = (): void => {
        // Commit raw replacements first (repoint the slot, retire the
        // superseded pins), then unpin explicit releases — the runtime
        // disarms the slot itself when the released closure holds it.
        for (const registration of retainedRegistrations) {
          if (registration.global !== null) {
            B.line(
              `call void @scr_ffi_commit_slot(ptr @${registration.table}, ptr ${registration.callback.name})`,
            );
          }
        }
        if (retainedReleases.some((release) => !release.foreign)) {
          host.declare(`declare void @scr_ffi_release(ptr, ptr)`);
        }
        if (retainedReleases.some((release) => release.foreign)) {
          host.declare(`declare void @scr_ffi_release_foreign(ptr, ptr)`);
        }
        for (const release of retainedReleases) {
          B.line(
            `call void @scr_ffi_release${release.foreign ? "_foreign" : ""}(ptr @${release.table}, ptr ${release.callback.name})`,
          );
        }
      };
      // Bracket the native call: a compiled callback it invokes leaves its
      // pending exception for the call site below (emitPendingCheck), and
      // the callback boundary must tell that apart from a host callback
      // invoked with no script FFI call on the stack (scr_ffi_queue.c's
      // scr_ffi_callback_settle). Without an FFI callback in the module
      // there is nothing to bracket.
      const tracksCallbacks = host.ffiCallbackAdapters.size > 0;
      const enterCall = (): void => {
        if (!tracksCallbacks) return;
        host.declare(`declare void @scr_ffi_call_enter()`);
        B.line(`call void @scr_ffi_call_enter()`);
      };
      const leaveCall = (): void => {
        if (!tracksCallbacks) return;
        host.declare(`declare void @scr_ffi_call_leave()`);
        B.line(`call void @scr_ffi_call_leave()`);
      };
      const callbacksMayThrow = callbackArgs.size > 0 || host.ffiHasRetainedCallback;
      if (entry.returns === "void") {
        enterCall();
        B.line(call);
        leaveCall();
        restoreRawContexts();
        finishRetainedReleases();
        if (callbacksMayThrow) host.emitPendingCheck();
        return { name: "", type: e.type };
      }
      const raw = B.tmp();
      enterCall();
      B.line(`${raw} = ${call}`);
      leaveCall();
      restoreRawContexts();
      finishRetainedReleases();
      if (entry.returns === "i64" || entry.returns === "u64" || entry.returns === "pointer") {
        host.declare(`declare ptr @scr_bigint_from_${entry.returns}(${retTy})`);
        const value = B.tmp();
        B.line(`${value} = call ptr @scr_bigint_from_${entry.returns}(${retTy} ${raw})`);
        const result = host.own({ name: value, type: e.type });
        if (callbacksMayThrow) host.emitPendingCheck();
        return result;
      }
      if (entry.returns === "f64") {
        const result = { name: raw, type: e.type };
        if (callbacksMayThrow) host.emitPendingCheck();
        return result;
      }
      if (entry.returns === "bool") {
        const value = B.tmp();
        B.line(`${value} = icmp ne i8 ${raw}, 0`);
        const result = { name: value, type: e.type };
        if (callbacksMayThrow) host.emitPendingCheck();
        return result;
      }
      const value = B.tmp();
      const op =
        entry.returns === "f32"
          ? "fpext"
          : entry.returns === "i8" || entry.returns === "i16" || entry.returns === "i32"
            ? "sitofp"
            : "uitofp";
      B.line(`${value} = ${op} ${retTy} ${raw} to double`);
      const result = { name: value, type: e.type };
      if (callbacksMayThrow) host.emitPendingCheck();
      return result;
    }
    case "closure": {
      const target = host.fnByName.get(e.fnName);
      if (!target)
        throw new InternalCompilerError(
          `llvm emitter bug: closure over unknown function ${e.fnName}`,
        );
      if (target.captures === undefined) {
        // Declared function as a value: the interned immortal closure —
        // every mention yields the same pointer, so `f === f` is true.
        host.fnValues.add(e.fnName);
        if (e.length !== undefined) {
          // The interned closure has one length for every mention, so each
          // mention records the same one, as below: the closure names itself
          // as its identity root and its boxes report the recorded length.
          const closure = `@${mangleFnClosure(e.fnName)}`;
          const lengthPtr = B.tmp();
          const identityPtr = B.tmp();
          B.line(`${lengthPtr} = getelementptr inbounds %ScrClosure, ptr ${closure}, i64 0, i32 5`);
          B.line(`store i32 ${e.length}, ptr ${lengthPtr}`);
          B.line(
            `${identityPtr} = getelementptr inbounds %ScrClosure, ptr ${closure}, i64 0, i32 6`,
          );
          B.line(`store ptr ${closure}, ptr ${identityPtr}`);
        }
        return host.own({
          name: host.retainFrame(`@${mangleFnClosure(e.fnName)}`, e.type),
          type: e.type,
        });
      }
      // Lifted async lambdas enter through their spawn wrapper (which
      // takes sc_env first, like every lifted function).
      // An environment that holds values (value-captures.ts) has its boxes
      // first, so `caps[]` and its count describe only those.
      const layout = e.adapts === true ? null : host.valueCaptures.layout(e.fnName);
      const c = B.tmp();
      if (layout === null) {
        host.declare(`declare ptr @scr_closure_new(ptr, ${host.sizeType})`);
        B.line(
          `${c} = call ptr @scr_closure_new(ptr @${host.callTarget(e.fnName)}, ${host.sizeType} ${e.captures.length})`,
        );
      } else {
        const type = host.environmentType(layout);
        host.declare(
          `declare ptr @scr_closure_new_values(ptr, ${host.sizeType}, ptr, ${host.sizeType})`,
        );
        B.line(
          `${c} = call ptr @scr_closure_new_values(ptr @${host.callTarget(e.fnName)}, ${host.sizeType} ${layout.boxes}, ptr ${host.environmentValues(layout)}, ${host.sizeType} ptrtoint (ptr getelementptr (${type}, ptr null, i32 1) to ${host.sizeType}))`,
        );
      }
      const out = host.own({ name: c, type: e.type });
      const functionKind =
        host.closureFunctionKind(target) | (layout === null ? 0 : CLOSURE_KIND.VALUES);
      if (functionKind) {
        const kindPtr = B.tmp();
        B.line(`${kindPtr} = getelementptr inbounds %ScrClosure, ptr ${c}, i64 0, i32 4`);
        B.line(`store i32 ${functionKind}, ptr ${kindPtr}`);
      }
      if (host.lendsEveryArgument(e.fnName)) {
        // The body that borrows its reference arguments, for callers that
        // keep them alive across the call (the runtime's comparator sort).
        const entry = B.tmp();
        B.line(`${entry} = getelementptr inbounds %ScrClosure, ptr ${c}, i64 0, i32 7`);
        B.line(`store ptr @${mangleBorrowedFunction(e.fnName)}, ptr ${entry}`);
      }
      if (e.length !== undefined) {
        // The function's own length, where its type carries parameters it
        // does not declare: a closure that names itself as its identity
        // root reports the recorded length from every box, as an adapter
        // reports the length of the function it stands for.
        const lengthPtr = B.tmp();
        const identityPtr = B.tmp();
        B.line(`${lengthPtr} = getelementptr inbounds %ScrClosure, ptr ${c}, i64 0, i32 5`);
        B.line(`store i32 ${e.length}, ptr ${lengthPtr}`);
        B.line(`${identityPtr} = getelementptr inbounds %ScrClosure, ptr ${c}, i64 0, i32 6`);
        B.line(`store ptr ${c}, ptr ${identityPtr}`);
      }
      e.captures.forEach((localId, i) => {
        const slot = layout?.slots[i];
        if (slot !== undefined && slot.kind !== "box") {
          host.storeEnvironmentValue(layout!, c, i, localId, true, e.loc);
          return;
        }
        const index = slot?.index ?? i;
        const box = host.captureBox(localId);
        const retained = host.retainBox(box);
        const caps = B.tmp();
        const capp = B.tmp();
        B.line(`${caps} = getelementptr inbounds %ScrClosure, ptr ${c}, i64 1 ; caps`);
        B.line(
          `${capp} = getelementptr inbounds ptr, ptr ${caps}, ${host.sizeType} ${index} ; caps[${llvmCommentText(index)}]`,
        );
        B.line(`store ptr ${retained}, ptr ${capp}`);
        if (i === 0 && e.adapts === true && target.captures?.[0]?.type.kind === "dyn") {
          // A checked adapter over a boxed function: it stands for that
          // function, and a box of it is that function again
          // (scr_dyn_new_func reads caps[0] of a closure of this kind).
          const slot = B.tmp();
          const original = B.tmp();
          const kindPtr = B.tmp();
          const own = B.tmp();
          const kind = B.tmp();
          B.line(`${slot} = getelementptr inbounds %ScrBox, ptr ${box}, i64 0, i32 5`);
          B.line(`${original} = load ptr, ptr ${slot}`);
          B.line(`${kindPtr} = getelementptr inbounds %ScrClosure, ptr ${c}, i64 0, i32 4`);
          B.line(`${own} = load i32, ptr ${kindPtr}`);
          B.line(`${kind} = or i32 ${own}, ${CLOSURE_KIND.CHECKED_ADAPTER}`);
          B.line(`store i32 ${kind}, ptr ${kindPtr}`);
          host.declare(`declare void @scr_dyn_adopt_identity(ptr, ptr)`);
          B.line(`call void @scr_dyn_adopt_identity(ptr ${c}, ptr ${original})`);
        } else if (i === 0 && e.adapts === true) {
          // A signature adapter stands for the function it forwards to.
          const slot = B.tmp();
          const original = B.tmp();
          B.line(`${slot} = getelementptr inbounds %ScrBox, ptr ${box}, i64 0, i32 5`);
          B.line(`${original} = load ptr, ptr ${slot}`);
          // Boxed adapters report the original's length (its static
          // arity, as the original's own boxes do).
          const source = target.captures?.[0]?.type;
          const length =
            source?.kind === "func"
              ? source.params.length - (source.restAbi === "typed" ? 1 : 0)
              : 0;
          host.declare(`declare void @scr_closure_adopt_identity(ptr, ptr, i32)`);
          B.line(`call void @scr_closure_adopt_identity(ptr ${c}, ptr ${original}, i32 ${length})`);
          if (host.receiverReaders.forwardsOnly(target)) {
            // The adapter forwards the ambient receiver to its original,
            // so it ignores the receiver exactly when the original does.
            const fromPtr = B.tmp(),
              from = B.tmp(),
              bit = B.tmp(),
              toPtr = B.tmp(),
              to = B.tmp(),
              kind = B.tmp();
            B.line(
              `${fromPtr} = getelementptr inbounds %ScrClosure, ptr ${original}, i64 0, i32 4`,
            );
            B.line(`${from} = load i32, ptr ${fromPtr}`);
            B.line(`${bit} = and i32 ${from}, ${CLOSURE_KIND.RECEIVER_FREE}`);
            B.line(`${toPtr} = getelementptr inbounds %ScrClosure, ptr ${c}, i64 0, i32 4`);
            B.line(`${to} = load i32, ptr ${toPtr}`);
            B.line(`${kind} = or i32 ${to}, ${bit}`);
            B.line(`store i32 ${kind}, ptr ${toPtr}`);
          }
        } else if (i === 0 && target.sourceName === "<void thunk>") {
          // A void thunk adapts only the listener's return value: it stands
          // for the listener itself, so a later off()/removeListener() by
          // the function's identity finds the registration.
          const slot = B.tmp();
          const original = B.tmp();
          B.line(`${slot} = getelementptr inbounds %ScrBox, ptr ${box}, i64 0, i32 5`);
          B.line(`${original} = load ptr, ptr ${slot}`);
          const source = target.captures?.[0]?.type;
          const length =
            source?.kind === "func"
              ? source.params.length - (source.restAbi === "typed" ? 1 : 0)
              : 0;
          host.declare(`declare void @scr_closure_adopt_identity(ptr, ptr, i32)`);
          B.line(`call void @scr_closure_adopt_identity(ptr ${c}, ptr ${original}, i32 ${length})`);
        }
      });
      return out;
    }
    case "viewOf": {
      const v = emitBorrowedInputs(host, [e.value])[0]!;
      const result = B.tmp();
      if (e.adapter === null) {
        // The checked-dynamic boundary marks the views it makes
        // (CHECKED_ADAPTER: the callable is in caps[0]).
        const kindPtr = B.tmp();
        const kind = B.tmp();
        const bit = B.tmp();
        B.line(`${kindPtr} = getelementptr inbounds %ScrClosure, ptr ${v.name}, i64 0, i32 4`);
        B.line(`${kind} = load i32, ptr ${kindPtr}`);
        B.line(`${bit} = and i32 ${kind}, ${CLOSURE_KIND.CHECKED_ADAPTER}`);
        B.line(`${result} = icmp ne i32 ${bit}, 0`);
        return { name: result, type: e.type };
      }
      // The view an adapter makes is the closure whose code is the
      // adapter's body: one load and a pointer comparison.
      const entry = B.tmp();
      const code = B.tmp();
      B.line(`${entry} = getelementptr inbounds %ScrClosure, ptr ${v.name}, i64 0, i32 1`);
      B.line(`${code} = load ptr, ptr ${entry}`);
      B.line(`${result} = icmp eq ptr ${code}, @${host.callTarget(e.adapter)}`);
      return { name: result, type: e.type };
    }
    case "viewSource": {
      // captures[0] of a view is the box of what it forwards to: the
      // function (the slot the adapter's identity adoption reads) or the
      // boundary's checked-dynamic callable.
      const v = emitBorrowedInputs(host, [e.value])[0]!;
      const caps = B.tmp();
      const box = B.tmp();
      const slot = B.tmp();
      const source = B.tmp();
      B.line(`${caps} = getelementptr inbounds %ScrClosure, ptr ${v.name}, i64 1 ; caps`);
      B.line(`${box} = load ptr, ptr ${caps}`);
      B.line(`${slot} = getelementptr inbounds %ScrBox, ptr ${box}, i64 0, i32 5`);
      B.line(`${source} = load ptr, ptr ${slot}`);
      return host.own({ name: host.retainFrame(source, e.type), type: e.type });
    }
    case "callValue": {
      // Calling through a closure value: load the fn pointer, pass the
      // closure itself first (the callValue ABI), then the declared
      // params — callees own their refcounted params.
      if (e.callee.type.kind !== "func")
        throw new InternalCompilerError("llvm emitter bug: callValue on non-func");
      const ft = e.callee.type;
      // A checked-dynamic variadic value's lifted signature carries one
      // trailing dyn array after its declared parameters, and an
      // `argumentsAll` value carries the actual-argument array there.
      const hiddenRest = funcHiddenParamCount(ft) > 0;
      if (e.args.length !== ft.params.length + (hiddenRest ? 1 : 0))
        throw new LlvmUnsupportedError("callValue:arity", e.loc);
      // A receiver that reads the ambient `this` binds what the callee
      // would see without a binding: the call forwards it unchanged and
      // needs no receiver bracket (signature adapters forward this way).
      const forwardsReceiver =
        e.receiver?.kind === "libCall" &&
        e.receiver.fn === "dyn.this" &&
        e.receiver.args.length === 0;
      const callee =
        host.stackCallbacks.emit(host, e.callee) ??
        (lendsCallee(host, e, forwardsReceiver)
          ? host.emitReadReceiver(e.callee)
          : emitBorrowedInput(host, e.callee));
      // A class instance bound as the callee's `this` (`h.fn(x)`) is boxed
      // only if the callee reads it: the receiver window records the
      // instance (owned by this frame for the whole call) with its typed-ref
      // recipe, and dyn.this builds the box on first read.
      // A record or an array bound as `this` (`holder.f(x)`) is recorded the
      // same way. The frontend holds it in a binding that lives through the
      // call (a hidden local, or a binding nothing can reassign), so it is
      // read where the receiver is pushed, without a reference of its own:
      // a callee that cannot read the receiver costs the call nothing.
      const lazyValue =
        e.receiver?.kind === "dynFrom" &&
        ((e.receiver.value.type.kind === "object" &&
          isDynTypedRefType(e.receiver.value.type) &&
          !host.shapeHost.isErrorClass(e.receiver.value.type.className)) ||
          e.receiver.value.type.kind === "record" ||
          e.receiver.value.type.kind === "array")
          ? e.receiver.value
          : null;
      const borrowedValue =
        lazyValue !== null && lazyValue.type.kind !== "object" && lazyValue.kind === "varRef"
          ? lazyValue
          : null;
      const ownedReceiver =
        lazyValue !== null && borrowedValue === null ? host.emitExpr(lazyValue) : null;
      const receiver =
        e.receiver === undefined || lazyValue !== null || forwardsReceiver
          ? null
          : host.emitExpr(e.receiver);
      const pushReceiver = (): void => {
        const lazyReceiver =
          ownedReceiver ?? (borrowedValue !== null ? host.emitReadReceiver(borrowedValue) : null);
        if (lazyReceiver) {
          const t = lazyReceiver.type;
          const recipe = typedRefRecipe(host, t);
          host.declare("declare void @scr_dyn_this_push_typed(ptr, ptr)");
          B.line(`call void @scr_dyn_this_push_typed(ptr ${lazyReceiver.name}, ptr ${recipe})`);
          return;
        }
        host.declare("declare void @scr_dyn_this_push_dyn(ptr)");
        B.line(`call void @scr_dyn_this_push_dyn(ptr ${receiver?.name ?? "null"})`);
      };
      const target = host.knownCallbackTarget(e.callee);
      const known = target?.known;
      const direct = target?.direct;
      // A known closure body that borrows reference parameters is entered
      // directly with lent arguments, as a direct call to a borrowing body
      // is: an argument is read without a reference when neither a later
      // argument nor the body can write what it was read from, and any
      // other value stays owned by this frame until the call returns. The
      // fallback through the closure's own entry passes owned values.
      //
      // An unknown closure is entered through its borrowing entry
      // (ScrClosure.fn_borrowed, which lends every reference argument) when
      // it has one and every reference argument can be lent across any of
      // the call's possible targets.
      // A declared function as a value lends through its interned closure's
      // borrowing wrapper, when it has one.
      let lent =
        known === undefined
          ? undefined
          : known.captures !== undefined
            ? host.callLifetimes.borrowed.get(known.name)
            : host.lendsEveryArgument(known.name)
              ? host.callLifetimes.borrowed.get(known.name)
              : undefined;
      let lend = lent
        ? borrowableInputs(host, e.args, false, host.referenceWrites?.summary(known!.name))
        : [];
      // A checked-dynamic variadic's hidden rest array is a reference too:
      // the owned entry consumes it, the borrowing entry only lends it.
      const hiddenRestIndex = hiddenRest ? ft.params.length : -1;
      let dynamic = false;
      if (!direct && (e.receiver === undefined || forwardsReceiver)) {
        const references = new Set<number>();
        ft.params.forEach((param, index) => {
          if (isRefCounted(param)) references.add(index);
        });
        if (hiddenRestIndex >= 0) references.add(hiddenRestIndex);
        if (references.size > 0) {
          const inputs = borrowableInputs(host, e.args, false, host.referenceWrites?.ownWrites(e));
          if ([...references].every((index) => inputs[index] === true)) {
            lent = references;
            lend = inputs;
            dynamic = true;
          }
        }
      }
      // A known callee's borrowed set names the parameters its body lends;
      // the hidden rest array is not among them when the body never reads
      // it, and handing it over unretained would leak it.
      if (lent && hiddenRestIndex >= 0 && !lent.has(hiddenRestIndex)) {
        lent = new Set([...lent, hiddenRestIndex]);
        lend = e.args.map((_, index) => (index === hiddenRestIndex ? false : lend[index]!));
      }
      if (lent) host.frames.push([]);
      const args = e.args.map((a, i) =>
        lent?.has(i) && lend[i] ? host.emitReadReceiver(a) : host.emitExpr(a),
      );
      args.forEach((a, i) => {
        if (!lent?.has(i)) host.toFrame(a);
      });
      const argListOf = (values: readonly LlValue[]): string =>
        [
          `ptr ${callee.name}`,
          // The hidden rest array has no declared parameter to name it.
          ...values.map((a, i) => `${host.llType(ft.params[i] ?? a.type)} ${a.name}`),
        ].join(", ");
      // The owned entry consumes a reference of each lent argument.
      const ownedArgs = (): LlValue[] =>
        lent
          ? args.map((a, i) =>
              lent.has(i) ? { name: host.retainFrame(a.name, a.type), type: a.type } : a,
            )
          : args;
      // An entry through the closure's own pointer brackets the call only
      // when the closure may observe the receiver (SCR_CLOSURE_KIND_RECEIVER_FREE).
      const invoke = (
        target: string,
        bracket: boolean,
        values = args,
        indirect = false,
      ): string => {
        const needsReceiver = bracket && !forwardsReceiver;
        let observes: string | null = null;
        if (needsReceiver) {
          host.declare("declare void @scr_dyn_this_pop()");
          if (indirect) {
            const kindPtr = B.tmp(),
              kind = B.tmp(),
              free = B.tmp();
            observes = B.tmp();
            B.line(
              `${kindPtr} = getelementptr inbounds %ScrClosure, ptr ${callee.name}, i64 0, i32 4`,
            );
            B.line(`${kind} = load i32, ptr ${kindPtr}`);
            B.line(`${free} = and i32 ${kind}, ${CLOSURE_KIND.RECEIVER_FREE}`);
            B.line(`${observes} = icmp eq i32 ${free}, 0`);
            const push = B.newLabel("receiver.push"),
              pushed = B.newLabel("receiver.call");
            B.condBr(observes, push, pushed);
            B.startBlock(push);
            pushReceiver();
            B.br(pushed);
            B.startBlock(pushed);
          } else pushReceiver();
        }
        const result = e.type.kind === "void" ? "" : B.tmp();
        B.line(
          `${result ? `${result} = ` : ""}call ${host.llType(e.type)} ${target}(${argListOf(values)})`,
        );
        if (observes !== null) {
          const pop = B.newLabel("receiver.pop"),
            popped = B.newLabel("receiver.done");
          B.condBr(observes, pop, popped);
          B.startBlock(pop);
          B.line("call void @scr_dyn_this_pop()");
          B.br(popped);
          B.startBlock(popped);
        } else if (needsReceiver) B.line("call void @scr_dyn_this_pop()");
        return result;
      };
      // The direct entry of a known target brackets the call when the target
      // may observe the receiver. A signature adapter that only forwards the
      // receiver to its original carries the original's RECEIVER_FREE bit
      // (set where the adapter closure is built), so its entry tests the bit,
      // like the entry through the closure's own pointer.
      const invokeKnown = (target: string): string => {
        const readers = host.receiverReaders;
        if (readers.ignores(known!)) return invoke(target, false);
        return invoke(target, true, args, readers.forwardsOnly(known!));
      };
      const lending =
        lent && !dynamic
          ? known!.captures !== undefined
            ? `@${mangleBorrowedFunction(known!.name)}`
            : `@${mangleBorrowingWrapper(known!.name)}`
          : undefined;
      // A known target outside the may-throw set leaves nothing pending, so
      // only the entry through the closure's own pointer needs the test.
      // Worker programs keep it on every path: there it also observes
      // termination, which loops count on (callTestsPending).
      const quiet =
        known !== undefined && !host.mayThrow.has(known.name) && host.mod.workers !== true;
      let pending = host.indirectMayThrow;
      let pendingGuard: string | undefined;
      let t: string;
      // A literal closure, or a binding an enclosing callback loop version
      // proved to hold its known function, enters it directly.
      if (
        direct &&
        (e.callee.kind === "closure" ||
          (e.callee.kind === "varRef" && host.knownCallbacks.has(e.callee.localId)))
      ) {
        t = invokeKnown(lending ?? direct);
        if (quiet) pending = false;
      } else {
        const fnp = B.tmp(),
          fn = B.tmp();
        B.line(`${fnp} = getelementptr inbounds %ScrClosure, ptr ${callee.name}, i64 0, i32 1`);
        B.line(`${fn} = load ptr, ptr ${fnp}`);
        if (dynamic) {
          const entryp = B.tmp(),
            entry = B.tmp(),
            has = B.tmp(),
            borrowing = B.newLabel("callback.lend"),
            owning = B.newLabel("callback.own"),
            done = B.newLabel("callback.done");
          B.line(
            `${entryp} = getelementptr inbounds %ScrClosure, ptr ${callee.name}, i64 0, i32 7`,
          );
          B.line(`${entry} = load ptr, ptr ${entryp}`);
          B.line(`${has} = icmp ne ptr ${entry}, null`);
          B.condBr(has, borrowing, owning);
          B.startBlock(borrowing);
          const lentResult = invoke(entry, true, args, true);
          const borrowingEnd = B.currentLabel();
          B.br(done);
          B.startBlock(owning);
          const ownedResult = invoke(fn, true, ownedArgs(), true);
          const owningEnd = B.currentLabel();
          B.br(done);
          B.startBlock(done);
          t = e.type.kind === "void" ? "" : B.tmp();
          if (t)
            B.line(
              `${t} = phi ${host.llType(e.type)} [ ${lentResult}, %${borrowingEnd} ], [ ${ownedResult}, %${owningEnd} ]`,
            );
        } else if (!direct) t = invoke(fn, true, ownedArgs(), true);
        else {
          // A global initializer may not have run, or a callback may enter
          // through a boundary the census cannot prove. Validate the actual
          // snapshotted pointer before choosing the direct entry. The fallback
          // keeps the ordinary receiver ABI and its initialization behavior.
          const matches = B.tmp(),
            fast = B.newLabel("callback.direct"),
            fallback = B.newLabel("callback.indirect"),
            done = B.newLabel("callback.done");
          B.line(`${matches} = icmp eq ptr ${fn}, ${direct}`);
          B.condBr(matches, fast, fallback);
          B.startBlock(fast);
          const specialized = invokeKnown(lending ?? direct);
          // `fast` may have split for exception checks; join from the end.
          const fastEnd = B.currentLabel();
          B.br(done);
          B.startBlock(fallback);
          const indirect = invoke(fn, true, ownedArgs(), true);
          const fallbackEnd = B.currentLabel();
          B.br(done);
          B.startBlock(done);
          t = e.type.kind === "void" ? "" : B.tmp();
          if (t)
            B.line(
              `${t} = phi ${host.llType(e.type)} [ ${specialized}, %${fastEnd} ], [ ${indirect}, %${fallbackEnd} ]`,
            );
          if (quiet && pending) {
            pendingGuard = B.tmp();
            B.line(`${pendingGuard} = phi i1 [ false, %${fastEnd} ], [ true, %${fallbackEnd} ]`);
          }
        }
      }
      if (e.type.kind === "void") {
        if (pending) host.emitPendingCheck(undefined, false, pendingGuard);
        if (lent) host.releaseTemps(host.frames.pop()!);
        return { name: "", type: e.type };
      }
      // The check runs AFTER the result temp joins the frame: an unwind
      // releases it (the dummy is NULL for refcounted returns).
      const out = host.own({ name: t, type: e.type });
      if (pending) host.emitPendingCheck(undefined, false, pendingGuard);
      if (lent) {
        host.toFrame(out);
        host.releaseTemps(host.frames.pop()!);
        return host.own(out);
      }
      return out;
    }
    case "selfRef":
      // The running closure itself (env is borrowed; the result owned).
      return host.own({ name: host.retainFrame("%sc_env", e.type), type: e.type });
    case "new": {
      // Allocate (fields zeroed, vt stamped), then run the ctor. The
      // ctor owns and releases its `this` param like any callee, so it
      // receives a +1 distinct from the one this expression returns.
      // A throwing constructor unwinds like any call; the half-built
      // object is in this frame and releases with it.
      const ctor = host.fnByName.get(`%${e.className}.constructor`);
      if (!ctor)
        throw new InternalCompilerError(
          `llvm emitter bug: new ${e.className} without a constructor`,
        );
      // An instance with an inline array field is allocated with room for
      // the elements of the array its constructor writes the field from
      // (ir/inline-arrays.ts made that argument a local).
      const tail = host.inlineTailOf(e.className);
      let count = "";
      if (tail !== undefined) {
        const source = e.args[tail.lengthArg];
        if (source?.kind !== "varRef")
          throw new InternalCompilerError(
            `llvm emitter bug: new ${e.className} reads its inline array from an expression`,
          );
        const arr = host.emitReadReceiver(source);
        const lenp = B.tmp();
        const len = B.tmp();
        B.line(
          `${lenp} = getelementptr inbounds %ScrArr, ptr ${arr.name}, i32 0, i32 ${SCR_ARR_FIELD.len}`,
        );
        B.line(`${len} = load i32, ptr ${lenp}`);
        count = `i32 ${len}`;
      }
      const o = B.tmp();
      B.line(`${o} = call ptr @${host.allocSym(mangleClassNew(e.className), e)}(${count})`);
      host.heapCensus?.countNew((line) => B.line(line), e.className);
      const out = host.own({ name: o, type: e.type });
      emitConstruction(host, e, o, ctor);
      return out;
    }
    case "classRef": {
      // The class itself as a value: the immortal class object's
      // address. The +1 retain is a no-op on immortals but keeps the
      // owned-temps discipline uniform (the regexLit pattern).
      const sym = host.classObjSym(e.className);
      if (e.captures !== undefined) {
        host.declare(`declare ptr @scr_classobj_new(ptr, ${host.sizeType})`);
        const value = B.tmp();
        B.line(
          `${value} = call ptr @scr_classobj_new(ptr @${sym}, ${host.sizeType} ${e.captures.length})`,
        );
        e.captures.forEach((id, index) => {
          const box = host.captureBox(id);
          const owned = host.retainBox(box);
          const caps = B.tmp();
          const slot = B.tmp();
          B.line(`${caps} = getelementptr inbounds %ScrClassObj, ptr ${value}, i64 1`);
          B.line(`${slot} = getelementptr inbounds ptr, ptr ${caps}, ${host.sizeType} ${index}`);
          B.line(`store ptr ${owned}, ptr ${slot}`);
        });
        return host.own({ name: value, type: e.type });
      }
      return host.own({ name: host.retainFrame(`@${sym}`, e.type), type: e.type });
    }
    case "newValue": {
      // Construction through a class VALUE: call the class object's
      // construct thunk. Every value legally in the slot shares the
      // static class's constructor ABI (the frontend's flow rule).
      if (e.callee.type.kind !== "classval")
        throw new InternalCompilerError("llvm emitter bug: newValue on non-classval callee");
      const cls = e.callee.type.className;
      const valueCtor = classValueConstructor(host.classMetaOf(cls).def);
      const ctor = host.fnByName.get(valueCtor.fn);
      if (!ctor)
        throw new InternalCompilerError(
          `llvm emitter bug: newValue on ${cls} without a constructor`,
        );
      const callee = host.emitExpr(e.callee);
      const args = e.args.map((a) => host.emitExpr(a));
      for (const a of args) host.toFrame(a); // the constructor owns its params
      const ctorp = B.tmp();
      const thunk = B.tmp();
      B.line(`${ctorp} = getelementptr inbounds %ScrClassObj, ptr ${callee.name}, i64 0, i32 3`);
      B.line(`${thunk} = load ptr, ptr ${ctorp}`);
      const argList = args
        .map((a, i) => `${host.llType(ctor.params[i + valueCtor.firstArg]!.type)} ${a.name}`)
        .join(", ");
      const t = B.tmp();
      B.line(`${t} = call ptr ${thunk}(ptr ${callee.name}${argList ? ", " + argList : ""})`);
      const out = host.own({ name: t, type: e.type });
      if (newValueMayThrow(cls, host.classMeta.get(cls), host.mayThrow)) host.emitPendingCheck();
      return out;
    }
    case "instanceOfValue": {
      // The interval check with the target loaded from the class object
      // (same numbering the vtables carry). Frontend guarantees both
      // sides are hierarchy members, so the operand has a vt word.
      if (e.value.type.kind !== "object")
        throw new InternalCompilerError("llvm emitter bug: instanceOfValue on a non-object");
      const v = host.emitExpr(e.value);
      const target = host.emitExpr(e.classValue);
      if (
        e.classValue.type.kind === "classval" &&
        host.classMeta.get(e.classValue.type.className)?.def.localCaptures !== undefined &&
        host.classMeta
          .get(e.value.type.className)
          ?.def.fields.some(
            (field) =>
              field.name ===
              `%classEnvironment:${e.classValue.type.kind === "classval" ? e.classValue.type.className : ""}`,
          )
      ) {
        const slot = B.tmp();
        const actual = B.tmp();
        const result = B.tmp();
        B.line(
          `${slot} = getelementptr inbounds %${mangleClassStruct(e.classValue.type.className)}, ptr ${v.name}, i64 0, i32 ${classEnvironmentIndex(host.classMeta.get(e.classValue.type.className)!)}`,
        );
        B.line(`${actual} = load ptr, ptr ${slot}`);
        B.line(`${result} = icmp eq ptr ${actual}, ${target.name}`);
        return { name: result, type: e.type };
      }
      const pre = host.loadVtPre(v.name, e.value.type.className);
      const tprep = B.tmp();
      const tpre = B.tmp();
      const tpostp = B.tmp();
      const tpost = B.tmp();
      B.line(`${tprep} = getelementptr inbounds %ScrClassObj, ptr ${target.name}, i64 0, i32 1`);
      B.line(`${tpre} = load ${host.sizeType}, ptr ${tprep}`);
      B.line(`${tpostp} = getelementptr inbounds %ScrClassObj, ptr ${target.name}, i64 0, i32 2`);
      B.line(`${tpost} = load ${host.sizeType}, ptr ${tpostp}`);
      if ([...host.classMeta.values()].some((meta) => meta.membership.length > 1)) {
        const test = B.tmp();
        B.line(
          `${test} = call i1 @sc_class_membership(${host.sizeType} ${pre}, ${host.sizeType} ${tpre}, ${host.sizeType} ${tpost})`,
        );
        return { name: test, type: e.type };
      }
      const ge = B.tmp();
      const le = B.tmp();
      const t = B.tmp();
      B.line(`${ge} = icmp sge ${host.sizeType} ${pre}, ${tpre}`);
      B.line(`${le} = icmp sle ${host.sizeType} ${pre}, ${tpost}`);
      B.line(`${t} = and i1 ${ge}, ${le}`);
      return { name: t, type: e.type };
    }
    case "promiseVoidWiden": {
      // One ScrPromise* either way — ownership transfers, type-only
      //.
      const v = host.emitExpr(e.value);
      host.toFrame(v);
      return host.own({ name: v.name, type: e.type });
    }
    case "upcast":
    case "downcast": {
      // Prefix layout: both directions are reinterprets of the SAME
      // pointer — no RC traffic, ownership transfers from the operand
      // temp to the result temp (struck so the one +1 releases exactly
      // once, under the RESULT type's release). A downcast verifies the
      // class tsc's narrowing proved (narrow-guards.ts).
      const v = host.emitExpr(e.value);
      // An unchecked downcast holds an instance of a layout-identical
      // ancestor (ir.ts): it has no class to verify.
      if (
        e.kind === "downcast" &&
        e.unchecked !== true &&
        e.type.kind === "object" &&
        v.type.kind === "object"
      )
        emitDowncastGuard(host, v.name, v.type.className, e.type.className);
      if (isRefCounted(v.type)) host.toFrame(v);
      return host.own({ name: v.name, type: e.type });
    }
    case "instanceOf": {
      // An array is an instance of a class declared `extends Array` when
      // its ext names that class (scr_arr_class_of).
      if (e.value.type.kind === "array") {
        const v = emitBorrowedInputs(host, [e.value])[0]!;
        host.declare(`declare ptr @scr_arr_class_of(ptr)`);
        const cls = host.B.tmp();
        const result = host.B.tmp();
        host.B.line(`${cls} = call ptr @scr_arr_class_of(ptr ${v.name})`);
        host.B.line(`${result} = icmp eq ptr ${cls}, ${arrayClassDescriptor(e.className)}`);
        return { name: result, type: e.type };
      }
      // O(1) preorder-interval test against the vtable the object
      // carries; the target's interval is a compile-time constant.
      if (e.value.type.kind !== "object")
        throw new InternalCompilerError("llvm emitter bug: instanceOf on a non-object");
      // The test only reads the vtable word: a borrowable operand needs no
      // retain/release pair around it.
      const v = emitBorrowedInputs(host, [e.value])[0]!;
      const result = emitClassMembership(
        host,
        v.name,
        e.value.type.className,
        e.className,
        `instanceof ${e.className}`,
      );
      return { name: result, type: e.type };
    }
    case "virtualCall": {
      // Dispatch through the receiver's vtable: the slot lives on the
      // method's root-most declaring class; every implementation shares
      // the slot's LLVM signature (override exactness), so the stored
      // pointer is the method function itself — no adapters (see
      // classes.ts).
      const meta = host.classMetaOf(e.className);
      const slotIdx = meta.root.slots.findIndex(
        (sl) =>
          sl.method === e.method && sl.declarer.pre <= meta.pre && meta.pre <= sl.declarer.post,
      );
      if (slotIdx < 0)
        throw new InternalCompilerError(
          `llvm emitter bug: no vtable slot for ${e.className}.${e.method}`,
        );
      const slot = meta.root.slots[slotIdx]!;
      // Callees own their params, except those the slot borrows
      // (LlEmitter.computeVirtualBorrowing): those are passed like borrowed
      // arguments of a direct call, owned snapshots living in this frame.
      const borrowed = host.virtualSlotBorrowed(meta.root.def.name, slotIdx);
      const inputs =
        borrowed.size > 0
          ? borrowableInputs(
              host,
              e.args,
              false,
              host.referenceWrites?.virtualWrites(e.className, e.method),
            )
          : [];
      if (borrowed.size > 0) host.frames.push([]);
      const args = e.args.map((a, index) =>
        borrowed.has(index) && inputs[index] ? host.emitReadReceiver(a) : host.emitExpr(a),
      );
      args.forEach((a, index) => {
        if (!borrowed.has(index)) host.toFrame(a);
      });
      const recv = args[0]!.name;
      const vt = B.tmp();
      const fnp = B.tmp();
      const fn = B.tmp();
      // Set once at allocation (classes.ts launders each new object).
      if (meta.idInRc)
        for (const line of classIdVtLines(meta, recv, vt, ", !invariant.group !{}"))
          B.line(line.trimStart());
      else {
        const vtp = B.tmp();
        B.line(
          `${vtp} = getelementptr inbounds %${classStructSym(e.className)}, ptr ${recv}, i64 0, i32 1`,
        );
        B.line(`${vt} = load ptr, ptr ${vtp}, !invariant.group !{}`);
      }
      B.line(
        `${fnp} = getelementptr inbounds %${mangleVtStruct(meta.root.def.name)}, ptr ${vt}, i64 0, i32 ${slotIdx + 1}`,
      );
      B.line(`${fn} = load ptr, ptr ${fnp} ; ${llvmCommentText(e.method)}`);
      const argList = args
        .map((a, i) => `${host.llType(slot.fn.params[i]!.type)} ${a.name}`)
        .join(", ");
      const guarded = guardedVirtualTargets(host, e, meta, slotIdx);
      if (guarded !== null) {
        // A closed implementation set (devirtualize.ts): test the loaded
        // slot against each implementation but the last and call the match
        // directly, so LLVM can inline the bodies. The vtable stores those
        // very entry points, so the calls are identical.
        const ret = host.llType(e.type);
        const done = B.newLabel("vcall.done");
        const incoming: string[] = [];
        guarded.forEach((callee, index) => {
          const last = index === guarded.length - 1;
          let next = "";
          if (!last) {
            const hit = B.tmp(),
              direct = B.newLabel("vcall.direct");
            next = B.newLabel("vcall.next");
            B.line(`${hit} = icmp eq ptr ${fn}, @${callee}`);
            B.condBr(hit, direct, next);
            B.startBlock(direct);
          }
          if (e.type.kind === "void") B.line(`call void @${callee}(${argList})`);
          else {
            const r = B.tmp();
            B.line(`${r} = call ${ret} @${callee}(${argList})`);
            incoming.push(`[ ${r}, %${B.currentLabel()} ]`);
          }
          B.br(done);
          if (!last) B.startBlock(next);
        });
        B.startBlock(done);
        if (e.type.kind === "void") {
          if (host.mayThrowMethods.has(e.method)) host.emitPendingCheck();
          if (borrowed.size > 0) host.releaseTemps(host.frames.pop()!);
          return { name: "", type: e.type };
        }
        const t = B.tmp();
        B.line(`${t} = phi ${ret} ${incoming.join(", ")}`);
        const out = host.own({ name: t, type: e.type });
        if (host.mayThrowMethods.has(e.method)) host.emitPendingCheck();
        if (borrowed.size > 0) {
          host.toFrame(out);
          host.releaseTemps(host.frames.pop()!);
          return host.own(out);
        }
        return out;
      }
      if (e.type.kind === "void") {
        B.line(`call void ${fn}(${argList})`);
        if (host.mayThrowMethods.has(e.method)) host.emitPendingCheck();
        if (borrowed.size > 0) host.releaseTemps(host.frames.pop()!);
        return { name: "", type: e.type };
      }
      const t = B.tmp();
      B.line(`${t} = call ${host.llType(e.type)} ${fn}(${argList})`);
      const out = host.own({ name: t, type: e.type });
      if (host.mayThrowMethods.has(e.method)) host.emitPendingCheck();
      if (borrowed.size > 0) {
        host.toFrame(out);
        host.releaseTemps(host.frames.pop()!);
        return host.own(out);
      }
      return out;
    }
    default: {
      const _exhaustive: never = e;
      void _exhaustive;
      throw new InternalCompilerError("unreachable");
    }
  }
}

/** The vtable entry symbols of a closed virtual call's implementations
 * (ExprOf<"virtualCall">.targets), or null to keep the indirect call. Every
 * target must be an implementation some emitted vtable of the static
 * class's subtree stores in this slot; anything else (a pruned body, a
 * runtime class in the subtree, a dev build) keeps the vtable dispatch. */
function guardedVirtualTargets(
  host: LlvmEmitterContext,
  e: ExprOf<"virtualCall">,
  meta: LlClassMeta,
  slotIdx: number,
): string[] | null {
  // Dev builds keep the single indirect call: their unoptimized frames
  // would grow with every guarded call site, and recursion depth with them.
  if (e.targets === undefined || e.targets.length < 2 || !host.optimizing) return null;
  const stored = new Set<string>();
  for (const other of host.classMeta.values()) {
    if (other.root !== meta.root || other.pre < meta.pre || other.pre > meta.post) continue;
    if (other.def.runtime === true) return null;
    const impl = vtEntriesFor(other)[slotIdx]?.impl;
    if (impl) stored.add(impl.def.name);
  }
  const symbols: string[] = [];
  for (const target of e.targets) {
    if (!stored.has(target)) return null;
    const implFn = `%${target}.${e.method}`;
    symbols.push(host.virtualEntry(implFn));
  }
  return symbols;
}

/** A constructor call's arguments after the receiver, i32 where the
 * constructor's i32 entry takes them. */
function ctorArguments(
  host: LlvmEmitterContext,
  ctorName: string,
  ctor: IrFunction,
  args: LlValue[],
  exprs: IrExpr[],
): string[] {
  const abi = host.int32Abis.get(ctorName);
  return args.map((a, i) =>
    abi?.params[i + 1]
      ? `i32 ${host.int32Argument(a, exprs[i]!)}`
      : `${host.llType(ctor.params[i + 1]!.type)} ${a.name}`,
  );
}

/** A direct call to a borrowed-return function whose result a receiver or
 * walk consumes without owning it (LlEmitter.canBorrowReceiver proved every
 * reference argument borrowable and every argument edge-preserving). The
 * result stays reachable from the borrowed arguments until the consumer. */
/** A closure value read from a location the call cannot write (a keyed
 * table entry, a field, a checked extraction of either) is entered without
 * a reference of its own: the location keeps the closure alive until the
 * call returns. Plain stable bindings already lend (emitBorrowedInput). */
function lendsCallee(
  host: LlvmEmitterContext,
  e: ExprOf<"callValue">,
  forwardsReceiver: boolean,
): boolean {
  const writes = host.referenceWrites;
  if (writes === null || host.canBorrowCallArgument(e.callee) || !host.canBorrowReceiver(e.callee))
    return false;
  const later = e.receiver === undefined || forwardsReceiver ? e.args : [e.receiver, ...e.args];
  return borrowableInputs(host, [e.callee, ...later], false, writes.ownWrites(e))[0] === true;
}

export function emitBorrowedResultCall(host: LlvmEmitterContext, e: ExprOf<"call">): LlValue {
  const callee = host.fnByName.get(e.callee);
  if (!callee || !host.borrowedReturns.has(e.callee))
    throw new InternalCompilerError(`llvm emitter bug: borrowed result of ${e.callee}`);
  const args = e.args.map((arg) =>
    isRefCounted(arg.type) ? host.emitReadReceiver(arg) : host.emitExpr(arg),
  );
  const abi = host.int32Abis.get(e.callee);
  const argList = args
    .map((a, i) =>
      abi?.params[i]
        ? `i32 ${host.int32Argument(a, e.args[i]!)}`
        : `${host.llType(callee.params[i]!.type)} ${a.name}`,
    )
    .join(", ");
  const t = host.B.tmp();
  const invoked = host.emitDirectCall(
    `${t} = call ${host.llType(e.type)} @${mangleBorrowedFunction(e.callee)}${abi ? INT32_ABI_SUFFIX : ""}(${argList}) ; borrowed result`,
    e.callee,
  );
  if (!invoked && host.mayThrow.has(e.callee)) host.emitPendingCheck();
  return { name: t, type: e.type };
}

/** Run the constructor of `new` over the allocated object `o` (fields
 * zeroed, header stamped). The ctor owns and releases its `this` param like
 * any callee, so it receives a +1 distinct from the caller's reference. */
export function emitConstruction(
  host: LlvmEmitterContext,
  e: ExprOf<"new">,
  o: string,
  ctor: IrFunction,
): void {
  const B = host.B;
  const ctorName = `%${e.className}.constructor`;
  const borrowed = host.callLifetimes.borrowed.get(ctorName);
  if (borrowed) {
    // The borrowed constructor body, like a direct call: this frame
    // owns the new object across the call, borrowed arguments stay
    // owned by a call frame, and projection-only parameters (stores
    // into nullable-pointer or inline union fields, tests) receive
    // private stack boxes.
    const projected = host.callLifetimes.parameters.get(ctorName);
    const inputs = borrowableInputs(
      host,
      e.args,
      host.referenceEffects.functions.has(ctorName),
      host.referenceWrites?.constructWrites(e.className),
    );
    host.frames.push([]);
    const args = e.args.map((a, i) => {
      if (borrowed.has(i + 1)) {
        if (projected?.has(i + 1) && canStackUnion(a, host.boxedUnionsById))
          return emitStackUnion(host, a).value;
        if (projected?.has(i + 1) && host.nullableFieldGet(a))
          return { name: host.emitOwnedNullableStack(a).box, type: a.type };
        // A scalar union owns nothing: its stack box is an independent copy.
        if (projected?.has(i + 1) && host.inlineUnions.record(a.type) && host.isStackUnionSource(a))
          return host.emitReadReceiver(a);
        if (inputs[i]) return host.emitReadReceiver(a);
      }
      return host.emitExpr(a);
    });
    args.forEach((a, i) => {
      if (!borrowed.has(i + 1)) host.toFrame(a);
    });
    const self = borrowed.has(0)
      ? o
      : (() => {
          const r = B.tmp();
          B.line(`${r} = call ptr @${mangleClassRetain(e.className)}(ptr ${o})`);
          return r;
        })();
    const argList = [`ptr ${self}`, ...ctorArguments(host, ctorName, ctor, args, e.args)].join(
      ", ",
    );
    B.line(
      `call void @${mangleBorrowedFunction(ctorName)}${host.int32Abis.has(ctorName) ? INT32_ABI_SUFFIX : ""}(${argList})`,
    );
    if (host.mayThrow.has(ctorName)) host.emitPendingCheck();
    host.releaseTemps(host.frames.pop()!);
    return;
  }
  const args = e.args.map((a) => host.emitExpr(a));
  for (const a of args) host.toFrame(a);
  const r = B.tmp();
  B.line(`${r} = call ptr @${mangleClassRetain(e.className)}(ptr ${o})`);
  const argList = [`ptr ${r}`, ...ctorArguments(host, ctorName, ctor, args, e.args)].join(", ");
  B.line(
    `call void @${mangleFunction(ctorName)}${host.int32Abis.has(ctorName) ? INT32_ABI_SUFFIX : ""}(${argList})`,
  );
  if (host.mayThrow.has(`%${e.className}.constructor`)) host.emitPendingCheck();
}

/** A call to the computed-read helper that takes the number,
 * `helper(value, index)`: the helper's own first test, made at the call. An
 * integer index below a checked array's length reads the element as the
 * helper reads it (dyn.arrAt), and every other receiver and index calls the
 * helper. The test is made in place, without the helper's three runtime
 * calls: the kind tag says whether the value is a checked array (dyn.arrLen
 * answers 0 for every other kind), and the index is compared with the
 * array's dense length as an integer. The call site calls only dyn.arrAt,
 * which the helper calls, so it links no runtime function the helper does
 * not link. The helper may answer a checked value or its jsval word. Both
 * operands must be variables or literals, since the read and the slow path
 * evaluate them again. Null when the call does not have that shape. */
function emitArrayElementRead(
  host: LlvmEmitterContext,
  e: ExprOf<"call">,
  callee: IrFunction,
  value: IrExpr,
  index: IrExpr,
): LlValue | null {
  if (callee.params[1]?.type.kind !== "f64" || index.type.kind !== "f64") return null;
  if (index.kind !== "varRef" && index.kind !== "numLit") return null;
  if (value.type.kind !== "dyn") return null;
  const word = callee.returnType.kind === "jsval";
  if ((callee.returnType.kind !== "dyn" && !word) || host.int32Abis.has(e.callee)) return null;
  const B = host.B;
  const loc = e.loc;
  const slow = B.newLabel("idx.slow");
  const join = B.newLabel("idx.join");
  const receiver = host.emitReadReceiver(value);
  const number = host.emitExpr(index);
  const isArray = B.tmp();
  B.line(`${isArray} = icmp eq i32 ${host.dynKind(receiver.name)}, ${DYN_KIND.ARR}`);
  const array = B.newLabel("idx.arr");
  B.condBr(isArray, array, slow);
  B.startBlock(array);
  // The conversion saturates: NaN converts to 0 and an infinity to an end
  // of the range, and neither converts back to itself. -0 converts to 0,
  // the element its property name "0" names. A negative integer compares
  // unsigned, above every length, and so does the end of the range that
  // 2^63 converts to.
  host.declare(`declare i64 @llvm.fptosi.sat.i64.f64(double)`);
  const integer = B.tmp();
  const back = B.tmp();
  const whole = B.tmp();
  B.line(`${integer} = call i64 @llvm.fptosi.sat.i64.f64(double ${number.name})`);
  B.line(`${back} = sitofp i64 ${integer} to double`);
  B.line(`${whole} = fcmp oeq double ${back}, ${number.name}`);
  const lengthPtr = B.tmp();
  const length = B.tmp();
  B.line(`${lengthPtr} = getelementptr inbounds i8, ptr ${receiver.name}, i64 16 ; ->v.arr.len`);
  B.line(`${length} = load ${host.sizeType}, ptr ${lengthPtr}`);
  let wideLength = length;
  if (host.sizeType !== "i64") {
    wideLength = B.tmp();
    B.line(`${wideLength} = zext ${host.sizeType} ${length} to i64`);
  }
  const below = B.tmp();
  const holds = B.tmp();
  B.line(`${below} = icmp ult i64 ${integer}, ${wideLength}`);
  B.line(`${holds} = and i1 ${whole}, ${below}`);
  const inRange = B.newLabel("idx.at");
  B.condBr(holds, inRange, slow);
  B.startBlock(inRange);
  const element: IrExpr = {
    kind: "libCall",
    fn: "dyn.arrAt",
    args: [value, index],
    type: DYN,
    loc,
  };
  host.frames.push([]);
  const fast = host.emitExpr(
    word ? { kind: "libCall", fn: "js.fromDyn", args: [element], type: e.type, loc } : element,
  );
  host.toFrame(fast);
  host.releaseTemps(host.frames.pop()!);
  const fastLabel = B.currentLabel();
  B.terminate(`br label %${join}`);
  B.startBlock(slow);
  host.frames.push([]);
  const read = emitCallExpr(host, e, false, false, undefined, true);
  host.toFrame(read);
  host.releaseTemps(host.frames.pop()!);
  const slowLabel = B.currentLabel();
  B.terminate(`br label %${join}`);
  B.startBlock(join);
  const result = B.tmp();
  B.line(`${result} = phi ptr [ ${fast.name}, %${fastLabel} ], [ ${read.name}, %${slowLabel} ]`);
  return host.own({ name: result, type: e.type });
}

/** A call to a numeric computed-read helper (IrFunction.fastRead "index")
 * `helper(value, String(index))`: scr_dyn_index_get answers dyn arrays and
 * live array capsules at the index without forming the key, and the helper
 * call (with its key string) runs only when that read has no answer. Both
 * operands must be variables or literals, since the slow path evaluates the
 * call again. The helper that takes the number is emitArrayElementRead's.
 * Null when the call does not have that shape. */
function emitNumericIndexRead(
  host: LlvmEmitterContext,
  e: ExprOf<"call">,
  callee: IrFunction,
): LlValue | null {
  const value = e.args[0];
  const key = e.args[1];
  if (e.args.length !== 2 || !value || !key || value.kind !== "varRef") return null;
  if (key.kind !== "toString") return emitArrayElementRead(host, e, callee, value, key);
  if (key.operand.type.kind !== "f64") return null;
  if (key.operand.kind !== "varRef" && key.operand.kind !== "numLit") return null;
  if (callee.returnType.kind !== "dyn" || host.int32Abis.has(e.callee)) return null;
  const B = host.B;
  const receiver = host.emitReadReceiver(value);
  const index = host.emitExpr(key.operand);
  host.declare(`declare ptr @scr_dyn_index_get(ptr, double)`);
  const fast = B.tmp();
  B.line(`${fast} = call ptr @scr_dyn_index_get(ptr ${receiver.name}, double ${index.name})`);
  const hit = B.tmp();
  B.line(`${hit} = icmp ne ptr ${fast}, null`);
  const fastLabel = B.currentLabel();
  const slow = B.newLabel("idx.slow");
  const join = B.newLabel("idx.join");
  B.condBr(hit, join, slow);
  B.startBlock(slow);
  host.frames.push([]);
  const read = emitCallExpr(host, e, false, false, undefined, true);
  host.toFrame(read);
  host.releaseTemps(host.frames.pop()!);
  const slowLabel = B.currentLabel();
  B.terminate(`br label %${join}`);
  B.startBlock(join);
  const result = B.tmp();
  B.line(`${result} = phi ptr [ ${fast}, %${fastLabel} ], [ ${read.name}, %${slowLabel} ]`);
  return host.own({ name: result, type: e.type });
}

/** The recipe a lazily boxed receiver of type `t` is built from: its RC
 * adapters, type key and live view, one per type. */
export function typedRefRecipe(host: LlvmEmitterContext, t: IrType): string {
  const key = typeKey(t);
  let recipe = host.typedRefRecipes.get(key);
  if (recipe !== undefined) return recipe;
  const adapter = host.liveDynRefAdapter(t);
  const rc = vAdapters(host.shapeHost, t);
  const ctor = typedRefConstructor(host.shapeHost, t);
  const kind = ctor.endsWith("_traced") ? 2 : ctor.endsWith("_observed") ? 1 : 0;
  // The box binds the same live view eager boxing attaches, so `in`,
  // for-in and Object.keys see the class members.
  const view = liveRefView(adapter);
  recipe = `@${host.contentSymbol("sc_trr_", key)}`;
  host.typedRefRecipes.set(key, recipe);
  host.journal?.allocated(recipe, "typedRefRecipe", [t]);
  host.resolveThunkDefs.push(
    `${recipe} = internal constant { ptr, ptr, ptr, ${host.sizeType}, ptr, ptr, i32, i32, ptr } { ptr ${rc.retain}, ptr ${rc.release}, ptr ${host.cstr(key)}, ${host.sizeType} ${Buffer.byteLength(key, "utf8")}, ptr @${adapter.snapshot}, ptr ${adapter.commit}, i32 ${kind}, i32 ${view?.code ?? 0}, ptr ${view?.ops ?? "null"} }`,
  );
  host.journal?.built();
  return recipe;
}

registerContentReplay("typedRefRecipe", (host, args) => typedRefRecipe(host, args[0] as IrType));
