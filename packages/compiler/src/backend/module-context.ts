/** Per-isolate module context (phase b of the TLS work): compile-time
 * opt-in with `SCRIPTC_MODULE_CONTEXT=1`. Worker executables then keep every
 * per-instance module binding in one `%ScrModule` block owned by the isolate
 * (the main program, or one heap block per JS worker) instead of emitting
 * each binding as its own thread-local global. Main and host threads address
 * the static main block; a worker allocates a zeroed block before its module
 * initializers run.
 *
 * Unset, nothing the compiler emits changes: non-worker builds see no
 * difference at all, and worker builds keep the thread-local globals they
 * have today. The default flip comes with the batched ABI-55 update. */
export function moduleContextRequested(env: NodeJS.ProcessEnv = process.env): boolean {
  return env["SCRIPTC_MODULE_CONTEXT"] === "1";
}
