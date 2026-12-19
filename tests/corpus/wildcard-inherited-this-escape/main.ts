// A subclass instance is the implicit `this` of an inherited package method.
// The package's computed-key write installs a wrapper on the subclass, so the
// instance escapes into the callee and the class keeps its marks.
import { Base } from "stub-base";

class Service extends Base {
  check(): string {
    return "original";
  }
}

const service = new Service();
const key: string = process.env["REGISTER_KEY"] ?? "check";
service.register(key, () => "wrapped");
console.log(service.check());
