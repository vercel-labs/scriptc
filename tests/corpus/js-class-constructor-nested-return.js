// A JavaScript constructor that returns early from a nested statement creates
// only the fields it reached: the fields assigned after the return are not own
// properties of that instance, and reading them answers undefined.

class Job {
  constructor(kind) {
    this.kind = kind;
    if (kind === "skip") return;
    this.result = "done";
  }
  report() {
    return this.kind;
  }
}

const skipped = new Job("skip");
const finished = new Job("run");

console.log(Object.keys(skipped).join(","), "|", Object.keys(finished).join(","));
console.log("result" in skipped, "result" in finished);
console.log(skipped.result, finished.result);
console.log(
  Object.prototype.hasOwnProperty.call(skipped, "result"),
  Object.prototype.hasOwnProperty.call(finished, "result"),
);
console.log(JSON.stringify(skipped), JSON.stringify(finished));
console.log(skipped.report(), finished.report());

// A return nested in a loop stops the sequence at the loop.
class Queue {
  constructor(items) {
    this.size = items.length;
    for (let i = 0; i < items.length; i++) {
      if (items[i] === null) return;
    }
    this.last = items.length > 0 ? items[items.length - 1] : 0;
  }
}

const queue = new Queue([1, 2, null, 4]);
const full = new Queue([1, 2, 3]);
console.log(Object.keys(queue).join(","), "|", Object.keys(full).join(","));
console.log(queue.last, full.last);

// A return nested in a catch clause ends construction too.
function read(raw) {
  if (raw === "bad") throw new Error("unreadable");
  return raw.length;
}

class Loader {
  constructor(raw) {
    this.raw = raw;
    let width;
    try {
      width = read(raw);
    } catch {
      return;
    }
    this.width = width;
    this.ready = true;
  }
}

const broken = new Loader("bad");
const loaded = new Loader("abcd");
console.log(Object.keys(broken).join(","), "|", Object.keys(loaded).join(","));
console.log("ready" in broken, "ready" in loaded, loaded.width);

// A return inside a nested function returns from that function, so the fields
// after the statement that holds it are created as usual.
class Reporter {
  constructor(values) {
    this.values = values;
    const pick = () => {
      if (!values.length) return null;
      return values[0];
    };
    this.first = pick();
  }
}

const empty = new Reporter([]);
const filled = new Reporter([7]);
console.log(Object.keys(empty).join(","), "|", Object.keys(filled).join(","));
console.log(empty.first, filled.first);

// A `function` declaration is a statement of its own: the returns inside it
// belong to that function, so the fields assigned after it are created as
// usual.
class Picker {
  constructor(values) {
    this.values = values;
    function firstOf(list) {
      if (list.length === 0) return null;
      return list[0];
    }
    this.first = firstOf(values);
  }
}

const noValues = new Picker([]);
const oneValue = new Picker([3]);
console.log(Object.keys(noValues).join(","), "|", Object.keys(oneValue).join(","));
console.log("first" in noValues, "first" in oneValue, noValues.first, oneValue.first);
console.log(JSON.stringify(noValues), JSON.stringify(oneValue));

// A derived constructor's own early return leaves the base fields it reached
// and adds none of its later ones.
class Base {
  constructor(name) {
    this.name = name;
  }
}
class Derived extends Base {
  constructor(name, extra) {
    super(name);
    if (!extra) return;
    this.extra = extra;
  }
}

const plain = new Derived("plain", 0);
const extra = new Derived("extra", 5);
console.log(Object.keys(plain).join(","), "|", Object.keys(extra).join(","));
console.log(plain.extra, extra.extra, plain instanceof Base, extra instanceof Base);
