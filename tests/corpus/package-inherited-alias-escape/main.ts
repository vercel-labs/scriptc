// A subclass reaches its package base through a local value alias: `const Base
// = AliasBase` names the same constructor, so `new App()` runs the package's
// constructor on the instance, which wraps the subclass's own method through a
// computed key. The typed call to `run` must reach that wrapper.
import { AliasBase } from "stub-alias";

const Base = AliasBase;

class App extends Base {
  run(): string {
    return "allowed";
  }
}

console.log(new App().run());
