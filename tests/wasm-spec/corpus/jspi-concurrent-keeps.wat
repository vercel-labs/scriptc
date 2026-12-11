;; The module of tests/corpus/webassembly-jspi-concurrent-keeps.ts: run keeps
;; the externref gate1 answers across the gate2 suspension and returns it, so
;; each parked call's frames hold a value its call chain must retain.
(module
  (import "js" "gate1" (func $g1 (result externref)))
  (import "js" "gate2" (func $g2 (result externref)))
  (func (export "run") (result externref)
    (local $a externref)
    (local.set $a (call $g1))
    (drop (call $g2))
    (local.get $a)))
