// @disallow-code-generation
// A call to a package's Function constructor throws Node's catchable
// EvalError under --disallow-code-generation-from-strings, which is what
// the compiled program does.
import { make } from "codegen-pkg";

try {
  make("return 1")();
} catch (error) {
  console.log(error.constructor.name + ": " + error.message);
}
