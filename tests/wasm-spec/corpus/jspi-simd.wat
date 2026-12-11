;; The module of tests/corpus/webassembly-jspi-simd.ts: wide returns a v128,
;; whose signature has no JavaScript representation and no call thunk;
;; narrow is an ordinary export.
(module
  (func (export "wide") (result v128)
    (v128.const i32x4 1 2 3 4))
  (func (export "narrow") (param i32) (result i32)
    (local.get 0)))
