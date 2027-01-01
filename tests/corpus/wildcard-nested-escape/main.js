// @ts-check
// A class instance nested inside an options record, an array, a Map or an
// outer record is handed to an untyped package: the package reaches the
// instance through the container and wraps its method with an authorization
// check, so the later direct call must hit the wrapper (Node throws). Each
// case uses its own class so a route that already escaped cannot mask one
// that did not; no untyped value is logged, so the scan's conservative
// "every class" answer cannot hide a missed containment either.
import { authorize, authorizeAt } from "stub-nested";

class RecordService {
  handle() {
    return "plain";
  }
}
class ArrayService {
  work() {
    return 1;
  }
}
class MapService {
  work() {
    return 1;
  }
}
class NestedService {
  work() {
    return 1;
  }
}

const inRecord = new RecordService();
const options = { service: inRecord };
authorize(options, "handle", () => false);
try {
  inRecord.handle();
  console.log("record plain");
} catch (err) {
  console.log("record denied");
}

const inArray = new ArrayService();
const services = [inArray];
authorizeAt(services, "work", () => false);
try {
  inArray.work();
  console.log("array plain");
} catch (err) {
  console.log("array denied");
}

const inMap = new MapService();
const byName = new Map([["service", inMap]]);
authorizeAt(byName, "work", () => false);
try {
  inMap.work();
  console.log("map plain");
} catch (err) {
  console.log("map denied");
}

const inNested = new NestedService();
const outer = { inner: { service: inNested } };
authorize(outer.inner, "work", () => false);
try {
  inNested.work();
  console.log("nested plain");
} catch (err) {
  console.log("nested denied");
}
