// @ts-check
// A callback handed to a package inside a spread tuple is called by the
// package, which replaces the method of the instance the callback answers.
// The later direct call must reach the replacement (Node throws): the
// callback's return type escapes with the spread's elements, so the class
// keeps its method marks. Each route uses its own class and method name so a
// route that already escaped cannot mask another.
import { wrap } from "stub-wrap";

class SpreadService {
  handleSpread() {
    return "plain";
  }
}
class TupleService {
  handleTuple() {
    return "plain";
  }
}
class DirectService {
  handleDirect() {
    return "plain";
  }
}

const spreadService = new SpreadService();
wrap(...[() => spreadService, "handleSpread"]);
try {
  spreadService.handleSpread();
  console.log("spread plain");
} catch (err) {
  console.log("spread denied");
}

const tupleService = new TupleService();
/** @type {[() => TupleService, string]} */
const tuple = [() => tupleService, "handleTuple"];
wrap(...tuple);
try {
  tupleService.handleTuple();
  console.log("tuple plain");
} catch (err) {
  console.log("tuple denied");
}

const directService = new DirectService();
wrap(() => directService, "handleDirect");
try {
  directService.handleDirect();
  console.log("direct plain");
} catch (err) {
  console.log("direct denied");
}
