// A `.length` write on an array-typed parameter whose value is a class
// instance (it arrived through `any`): Node writes an own property on the
// instance, so the write must land and keep the instance's key order.
class Gadget {
  tag = "gadget";
}

function resize(target: unknown[]): void {
  target.length = 7;
}

const gadget: any = new Gadget();
resize(gadget);
console.log("parameter", gadget.length, Object.keys(gadget).join(","), "length" in gadget);
