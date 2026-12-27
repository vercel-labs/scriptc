;; The module of tests/corpus/webassembly-jspi-stalled-keeps.ts: take returns
;; the externref the suspending js.gate import answers, so every call retains
;; one until it returns.
(module
  (import "js" "gate" (func $gate (result externref)))
  (func (export "take") (result externref)
    (call $gate)))
