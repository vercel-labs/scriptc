import { BOOL, DYN, F64, VOID } from "../ir.js";
import { defineLibFnSignatures } from "./shared.js";

/** The wasm builtin call slots. */
export const wasmSignatures = defineLibFnSignatures({
  /** WebAssembly (scr_wasm.c): modules translated at build time
   * (wasm/translate.ts), found at run time by the SHA-256 of their bytes.
   * compile and instantiate over bytes settle on a later loop turn;
   * instantiate over a Module settles now, as in Node. `wasm.is` answers
   * instanceof for Module, Instance, Memory, Table and Global (kinds 0-4),
   * CompileError, LinkError, RuntimeError and SuspendError (5-8), and
   * Suspending (9), and Tag and Exception (10-11); `wasm.errorNew`
   * constructs one of the error classes (kind 5-8, message, options). */
  "wasm.compile": { argTypes: [DYN], result: { kind: "promise", inner: DYN } },
  /** WebAssembly.compileStreaming(source) and instantiateStreaming(source,
   * imports) (scr_wasm_streaming.c): the response checks and body read of
   * Node's wasm_web_api, over the bytes hashed like compile's. */
  "wasm.compileStreaming": { argTypes: [DYN], result: { kind: "promise", inner: DYN } },
  "wasm.instantiateStreaming": { argTypes: [DYN, DYN], result: { kind: "promise", inner: DYN } },
  "wasm.validate": { argTypes: [DYN], result: BOOL },
  "wasm.instantiate": { argTypes: [DYN, DYN], result: { kind: "promise", inner: DYN } },
  "wasm.moduleNew": { argTypes: [DYN], result: DYN },
  "wasm.instanceNew": { argTypes: [DYN, DYN], result: DYN },
  "wasm.is": { argTypes: [DYN, F64], result: BOOL },
  "wasm.errorNew": { argTypes: [F64, DYN, DYN], result: DYN },
  /** new WebAssembly.Memory(descriptor), Table(descriptor, value),
   * Global(descriptor, value) (an undefined value is the type's default),
   * Tag(descriptor) and Exception(tag, values, options); `wasm.newRefusal`
   * answers the function value a call to Module, Instance, Memory, Table,
   * Global, Tag, Exception or Suspending (kinds 0-7) without new reaches,
   * which throws Node's TypeError once the call has evaluated its
   * arguments. */
  "wasm.memoryNew": { argTypes: [DYN], result: DYN },
  "wasm.tableNew": { argTypes: [DYN, DYN], result: DYN },
  "wasm.globalNew": { argTypes: [DYN, DYN], result: DYN },
  "wasm.tagNew": { argTypes: [DYN], result: DYN },
  "wasm.exceptionNew": { argTypes: [DYN, DYN, DYN], result: DYN },
  "wasm.newRefusal": { argTypes: [F64], result: DYN },
  /** WebAssembly.Module.imports(module), exports(module) and
   * customSections(module, name): checked-dynamic arrays of descriptor
   * objects and ArrayBuffers. */
  "wasm.moduleImports": { argTypes: [DYN], result: DYN },
  "wasm.moduleExports": { argTypes: [DYN], result: DYN },
  "wasm.moduleCustomSections": { argTypes: [DYN, DYN], result: DYN },
  /** `v.valueOf()` on a WebAssembly-typed receiver: a Global's value,
   * dyn.valueOf's answer for anything else. */
  "wasm.valueOf": { argTypes: [DYN], result: DYN },
  "wasm.prototypeMethod": { argTypes: [F64, F64], result: DYN },
  /** new WebAssembly.Suspending(fn): a value that marks an import as
   * suspending, carrying the program's class-thenable reader; WebAssembly.promising(export):
   * an async function over a WebAssembly export. */
  "wasm.suspendingNew": { argTypes: [DYN, DYN], result: DYN },
  /** Registers the program's class-thenable reader for the Suspending
   * wrappers built from the constructor value, which carry no reader of
   * their own. Emitted once at startup. */
  "wasm.setSuspendingReader": { argTypes: [DYN], result: VOID },
  "wasm.promising": { argTypes: [DYN], result: DYN },
  /** `new WebAssembly.promising(fn)`: its argument evaluates, then the call
   * throws Node's "not a constructor" TypeError. */
  "wasm.notConstructor": { argTypes: [DYN], result: DYN },
  /** WebAssembly.compile (0), instantiate (1) and validate (2) as function
   * values, and the namespace object holding them. */
  "wasm.function": { argTypes: [F64], result: DYN },
  "wasm.namespace": { argTypes: [], result: DYN },
  /** The global object viewed through a cast to a type with a WebAssembly
   * member: an object holding the namespace. */
  "wasm.globalView": { argTypes: [], result: DYN },
});
