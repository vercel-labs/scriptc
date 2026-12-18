// A slot written once from a fresh dictionary is rebound through an alias of
// its holder to a class instance, then written through the original path with
// a runtime key. Node runs the installed wrapper; the census must observe the
// write, because freshness belongs to the binding, not to the path's text.
class Service {
  check(): string {
    return "original";
  }
}

type Holder = { slot: { [key: string]: unknown } };

let holder: Holder = { slot: {} };
const alias = holder;
holder.slot = Object.create(null);
alias.slot = new Service() as unknown as { [key: string]: unknown };
const key: string = process.env["SLOT_KEY"] ?? "check";
holder.slot[key] = () => "wrapped";
const service = holder.slot as unknown as Service;
console.log(service.check());

// A generic class's specializations all reach the same untyped code, so an
// instance keeps its marks even though the declaration type Service<T> is not
// assignable to Service<string>: the runtime-key write reaches the wrapper.
class GenericService<T> {
  constructor(public label: T) {}

  check(): string {
    return "original";
  }
}

const generic = new GenericService("id");
const genericSlot = generic as unknown as { [key: string]: unknown };
const genericKey: string = process.env["SLOT_KEY"] ?? "check";
genericSlot[genericKey] = () => "wrapped";
console.log(generic.check());

// A slot whose initializer is a call has an initial state the census cannot
// see, so it is never provably fresh: the runtime-key write still reaches the
// instance the binding holds.
function makeSlot(value: unknown): { [key: string]: unknown } {
  return value as { [key: string]: unknown };
}

const called = new GenericService(2);
const callSlot = makeSlot(called);
callSlot[genericKey] = () => "wrapped";
console.log(called.check());
