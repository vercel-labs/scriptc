// A module-level binding assigned in an expression has no fixed definition:
// it can hold the class instance at a descriptor store, whose properties live
// in the instance's property bag. The unused-bag analysis must not treat the
// global as its plain-object initializer.
let slot: any = {};
class Secret {
  secret = "hunter2";
}
const instance: any = new Secret();
const passed = (slot = instance);
Object.defineProperty(slot, "extra", { value: 1, enumerable: true });
console.log(passed === instance, slot.extra, JSON.stringify(slot));
const again = (slot = new Secret());
slot.increment = 2;
console.log(again === slot, slot.increment, JSON.stringify(slot));
