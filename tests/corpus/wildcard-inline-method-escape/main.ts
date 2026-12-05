// An inline object literal's method and getter answer a class instance to a
// package, which installs a computed-key wrapper on it. A method or getter in
// an escaping literal is an escape site: its return reaches untyped code.
import { installFromGetter, installFromMethod } from "stub-inline";

class MethodService {
  check(): string {
    return "method";
  }
}

class GetterService {
  check(): string {
    return "getter";
  }
}

const methodService = new MethodService();
installFromMethod(
  {
    obtain() {
      return methodService;
    },
  },
  process.env["METHOD_KEY"] ?? "check",
);
console.log(methodService.check());

const getterService = new GetterService();
installFromGetter(
  {
    get obtained() {
      return getterService;
    },
  },
  process.env["GETTER_KEY"] ?? "check",
);
console.log(getterService.check());
