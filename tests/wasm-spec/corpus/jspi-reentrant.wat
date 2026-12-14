;; The module of tests/corpus/webassembly-jspi-reentrant.ts: run calls the
;; suspending js.fetch import and adds one to its result. Two promising calls
;; park two fibers on the same instance at once, and their imports resolve in
;; the opposite order.
(module
  (import "js" "fetch" (func $fetch (param i32) (result i32)))
  (func (export "run") (param i32) (result i32)
    (i32.add (call $fetch (local.get 0)) (i32.const 1))))
