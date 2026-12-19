// @ts-check
// A callback held in a record handed to a package as a direct argument: the
// package calls the record's callback and replaces the method of the instance
// it answers, so the callback's return type escapes with the record. The
// later direct call must reach the replacement (Node throws).
import { wrapAt, wrapService } from "stub-record";

class Service {
  m8() {
    return "plain";
  }
}

const service = new Service();
const options = { make: () => service };
wrapAt(options, "m8");
try {
  service.m8();
  console.log("plain");
} catch (err) {
  console.log("denied");
}

// The same escape through a named import whose declared parameter is a plain
// `object`: the import alias must resolve to the package's function before the
// callee is attributed, or the wrapper is installed behind the census's back.
const second = new Service();
wrapService(second, "m8");
try {
  second.m8();
  console.log("plain");
} catch (err) {
  console.log("denied");
}
