(module
  (func (export "wrong") (result i32) i32.const 5)
  (func (export "right") (param i32) (result i32) local.get 0 i32.const 1 i32.add)
)
