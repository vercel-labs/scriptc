// A JavaScript function that carries properties (the debounce/throttle
// shape) is stored in a class field and called as a method. The field's
// type is the function-with-properties hybrid plus undefined, its rest
// parameter is an inferred any[], and the call lowers through the hybrid's
// callable slot.
const schedule = (fn, ms) => {
  let timer;
  const run = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
  run.cancel = () => {
    clearTimeout(timer);
  };
  run.flush = () => {
    clearTimeout(timer);
    fn();
  };
  return run;
};

class Job {
  dispose;
  constructor() {
    this.dispose = schedule((value) => console.log("done", value), 1);
  }
  go(value) {
    this.dispose(value);
  }
}

const job = new Job();
job.go(7);

const wrapped = (...args) => args.join("-");
wrapped.label = "wrapped";
console.log(wrapped(1, 2, 3), wrapped.label);
