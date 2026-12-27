;; The module of tests/corpus/webassembly-fiber-externref-eager.ts: run reads
;; the refs table's slot into a local, then calls js.startInner, whose stack
;; overwrites that slot while run's local still holds the value. Overwriting
;; a table slot keeps the old reference alive only until the outermost Wasm
;; call on the thread returns, whichever stack stored it.
(module
  (import "js" "startInner" (func $startInner))
  (table $refs 1 externref)
  (export "refs" (table $refs))
  (func (export "setRef") (param externref)
    (table.set $refs (i32.const 0) (local.get 0)))
  (func (export "clearRef")
    (table.set $refs (i32.const 0) (ref.null extern)))
  (func (export "readRef") (result externref)
    (table.get $refs (i32.const 0)))
  (func (export "run") (result externref)
    (local $saved externref)
    (local.set $saved (table.get $refs (i32.const 0)))
    (call $startInner)
    (local.get $saved)))
