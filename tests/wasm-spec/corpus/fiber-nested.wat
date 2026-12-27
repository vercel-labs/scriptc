;; The module of tests/corpus/webassembly-nested-fiber-state.ts: run() calls
;; the js.inner import and then counts down with a self-recursive export, so
;; calling count(5) from the import's async function runs checked Wasm on a
;; fiber while run() is still on the caller's stack.
(module
  (import "js" "inner" (func $inner (result i32)))
  (func $count (export "count") (param i32) (result i32)
    (if (result i32) (i32.eqz (local.get 0))
      (then (i32.const 0))
      (else
        (i32.add
          (i32.const 1)
          (call $count (i32.sub (local.get 0) (i32.const 1)))))))
  (func (export "run") (result i32)
    (i32.add (call $inner) (call $count (i32.const 5)))))
