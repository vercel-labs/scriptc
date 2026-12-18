// An app subclass hands itself to package code by calling the inherited
// method: `super.guard()` runs the package's method with the subclass
// instance, which then wraps the subclass's OWN method through a computed key.
// The typed call to `run` must reach that wrapper.
import { AuthBase } from "stub-auth";

class App extends AuthBase {
  run(): string {
    return "allowed";
  }

  start(): string {
    super.guard();
    return this.run();
  }
}

console.log(new App().start());
