// A dynamic store to a class field keeps Node's value when the value is not a
// proven int32: a literal outside the int32 range, a helper that rebinds the
// parameter it stores, and a base-class dispatch that reaches an override.
// Each field stays a double in that case, so nothing wraps or traps.
class WideRange {
  length: number;

  constructor(length = 0) {
    this.length = length | 0;
  }
}

class ForwardedRange {
  count: number;

  constructor(count = 0) {
    this.count = count | 0;
  }
}

class Storer {
  store(_target: any, _value: number): void {}
}

class VirtualRange extends Storer {
  size: number;

  constructor(size = 0) {
    super();
    this.size = size | 0;
  }

  override store(target: any, value: number): void {
    target.size = value;
  }
}

const wide = new WideRange(0);
const wideView: any = wide;
wideView.length = 4294967295;
console.log("wide", wide.length);
wideView.length = -2147483649;
console.log("below int32", wide.length);

const forwarded = new ForwardedRange(0);
function forward(target: any, value: number): void {
  value = 2.5;
  target.count = value;
}
forward(forwarded, 1);
console.log("rebound", forwarded.count);

const virtual = new VirtualRange(0);
const sub = new VirtualRange(0);
sub.store(virtual, 7);
function via(base: Storer, target: any, value: number): void {
  base.store(target, value);
}
via(sub, virtual, 1.5);
console.log("virtual", virtual.size);

class StoreBase {
  length: number;

  constructor(value: any) {
    this.length = 0;
    (this as any).length = value;
  }
}

class StoreSub extends StoreBase {
  constructor() {
    super(1);
  }
}

console.log("constructor", new StoreBase(1).length, new StoreBase(2.5).length, new StoreSub().length);
