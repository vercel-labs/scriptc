;; The module of tests/corpus/webassembly-jspi-basic.ts: run calls the
;; js.fetch import marked WebAssembly.Suspending before adding one, inner
;; does the same without the add, and viaJs reaches js.fetch through the
;; plain (non-suspending) js.plain import, so the suspending call has a
;; JavaScript frame between it and the promising entry.
(module
  (import "js" "fetch" (func $fetch (param i32) (result i32)))
  (import "js" "plain" (func $plain (param i32) (result i32)))
  (func (export "run") (param i32) (result i32)
    (i32.add (call $fetch (local.get 0)) (i32.const 1)))
  (func (export "inner") (param i32) (result i32)
    (call $fetch (local.get 0)))
  (func (export "viaJs") (param i32) (result i32)
    (call $plain (local.get 0))))
