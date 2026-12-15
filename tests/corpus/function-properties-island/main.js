// @requires-libnode
// The compat throttle shape: a generic function-with-properties value whose
// declaration names its call signature through `Parameters<T>`, resolved
// against the package's JavaScript implementation (an unannotated rest
// function). It is stored in a class field and called as a method, so the
// field holds the hybrid plus undefined until the constructor assigns it.
import { throttle } from "hybrid-pkg/compat";

class Job {
  dispose;
  constructor() {
    this.dispose = throttle((...args) => console.log("done", args.length), 1);
  }
  go(value) {
    this.dispose(value);
  }
}

new Job().go(7);
