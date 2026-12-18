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

// A parameter's caller-supplied value is not something the census saw: a fresh
// assignment to the parameter later must not make the incoming instance look
// always fresh, or the wrapper installed through it would be skipped.
function install(service: Service): void {
  const installKey: string = process.env["SLOT_KEY"] ?? "check";
  (service as unknown as { [key: string]: unknown })[installKey] = () => "wrapped";
  service = new Service();
  console.log(service.check());
}

const fromParameter = new Service();
install(fromParameter);
console.log(fromParameter.check());

// An intersection-typed value carries its arms: a service reached only through
// `Options & { service: Service }` still escapes to the package that installs
// the wrapper, so the typed call hits the wrapper, not the original method.
type Options = { readonly label: string };
type WithService = Options & { readonly service: Service };

function wrapThrough(options: WithService): string {
  const wrapKey: string = process.env["WRAP_KEY"] ?? "check";
  (options.service as unknown as { [key: string]: unknown })[wrapKey] = () => "wrapped";
  return options.service.check();
}

const intersect = { label: "x", service: new Service() } as WithService;
console.log(wrapThrough(intersect));

// A destructuring assignment writes every target it names: a binding that
// started as a fresh literal and is rebound to a class instance this way is not
// always fresh, so the wrapper installed through it is seen by the typed call.
let destructured: unknown = {};
[destructured] = [new Service()];
const rebound = destructured as Service;
const reboundKey: string = process.env["DESTRUCTURED_KEY"] ?? "check";
(rebound as unknown as { [key: string]: unknown })[reboundKey] = () => "wrapped";
console.log(rebound.check());
