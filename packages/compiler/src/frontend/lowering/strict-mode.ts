/* Strict-mode classification lives in program.ts, where the CommonJS and
 * ESM file classification it needs also lives; the lowering imports it from
 * here. `isStrictCode` answers the checker's view of a node's scope, which
 * treats every file as a module; `isStrictRuntimeCode` answers how Node runs
 * the file, which is what a strictness flag handed to the runtime must follow. */
export { isStrictCode, isStrictRuntimeCode } from "../program.js";
