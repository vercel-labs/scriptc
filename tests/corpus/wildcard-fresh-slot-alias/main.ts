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
