// A per-instance accessor a program defines on a JavaScript class instance
// shadows the class's accessor: computed and named reads, plain writes,
// compound updates and increments all reach the own getter and setter.
class Counter {
  constructor() {
    this.n = 0;
  }
  get count() {
    return this.n;
  }
  set count(value) {
    this.n = value;
  }
}
function fresh() {
  const counter = new Counter();
  const state = { own: 0 };
  Object.defineProperty(counter, "count", {
    get() {
      return 100;
    },
    set(value) {
      state.own = value;
    },
    configurable: true,
  });
  return { counter, state };
}
{
  const { counter, state } = fresh();
  console.log("post-increment:", counter["count"]++, counter.n, state.own, counter.count);
}
{
  const { counter, state } = fresh();
  console.log("pre-increment:", ++counter["count"], counter.n, state.own, counter.count);
}
{
  const { counter, state } = fresh();
  console.log("post-decrement:", counter["count"]--, counter.n, state.own, counter.count);
}
{
  const { counter, state } = fresh();
  const key = "count";
  console.log("literal key:", counter[key]++, counter.n, state.own, counter.count);
}
{
  const { counter, state } = fresh();
  console.log("dot increment:", counter.count++, counter.n, state.own, counter.count);
}
{
  const { counter, state } = fresh();
  counter["count"] = 7;
  console.log("bracket write:", counter.n, state.own, counter.count);
}
{
  const { counter, state } = fresh();
  counter.count = 8;
  console.log("dot write:", counter.n, state.own, counter.count);
}
{
  const { counter, state } = fresh();
  counter["count"] += 3;
  console.log("bracket compound:", counter.n, state.own, counter.count);
}
{
  const { counter, state } = fresh();
  counter.count -= 4;
  console.log("dot compound:", counter.n, state.own, counter.count);
}
{
  const plain = new Counter();
  plain["count"]++;
  console.log("declared setter:", plain.n, plain.count);
}

// An own getter-only accessor answers the write: sloppy code ignores it and
// strict code throws a TypeError. The class's setter never runs either way.
{
  const counter = new Counter();
  Object.defineProperty(counter, "count", {
    get() {
      return 100;
    },
    configurable: true,
  });
  console.log("own getter-only sloppy:", counter["count"]++, counter.n, counter.count);
}

// An own non-writable data property answers the write the same way.
{
  const counter = new Counter();
  Object.defineProperty(counter, "count", {
    value: 50,
    writable: false,
    configurable: true,
  });
  console.log("own non-writable sloppy:", counter["count"]++, counter.n, counter.count);
}

// The same writes inside a class body are strict code and throw, while the
// own property keeps its value.
class StrictProbe {
  constructor() {
    this.getterOnly = new Counter();
    Object.defineProperty(this.getterOnly, "count", {
      get() {
        return 100;
      },
      configurable: true,
    });
    this.nonWritable = new Counter();
    Object.defineProperty(this.nonWritable, "count", {
      value: 50,
      writable: false,
      configurable: true,
    });
  }
  writeGetterOnly() {
    this.getterOnly["count"] = 5;
  }
  writeNonWritable() {
    this.nonWritable["count"] = 5;
  }
}
{
  const probe = new StrictProbe();
  try {
    probe.writeGetterOnly();
    console.log("own getter-only strict: no throw");
  } catch (error) {
    console.log(
      "own getter-only strict:",
      error instanceof TypeError,
      probe.getterOnly.n,
      probe.getterOnly.count,
    );
  }
  try {
    probe.writeNonWritable();
    console.log("own non-writable strict: no throw");
  } catch (error) {
    console.log(
      "own non-writable strict:",
      error instanceof TypeError,
      probe.nonWritable.n,
      probe.nonWritable.count,
    );
  }
}

// An own writable data property takes the write in place, without running
// the class's setter.
{
  const counter = new Counter();
  Object.defineProperty(counter, "count", {
    value: 5,
    writable: true,
    configurable: true,
  });
  counter["count"] += 2;
  console.log("own writable data:", counter.count, counter.n);
}

// The right-hand side runs before the write reads the receiver's own
// descriptor: a descriptor it defines answers the write even though the
// instance held none when the assignment began.
{
  const counter = new Counter();
  function defineOwnData() {
    Object.defineProperty(counter, "count", {
      value: 7,
      writable: true,
      configurable: true,
    });
    return 7;
  }
  counter.count = defineOwnData();
  console.log("rhs defines own data:", counter.count, counter.n);
}
{
  const counter = new Counter();
  const state = { own: 0 };
  function defineOwnAccessor() {
    Object.defineProperty(counter, "count", {
      get() {
        return 100;
      },
      set(value) {
        state.own = value;
      },
      configurable: true,
    });
    return 12;
  }
  counter["count"] = defineOwnAccessor();
  console.log("rhs defines own accessor:", counter.count, counter.n, state.own);
}

// The receiver expression runs exactly once for the write: a second
// evaluation would increment `made` again and pick the other instance.
{
  const first = new Counter();
  const second = new Counter();
  Object.defineProperty(first, "count", {
    get() {
      return 10;
    },
    set(value) {
      this.n = value;
    },
    configurable: true,
  });
  let made = 0;
  console.log(
    "effectful receiver:",
    (made++ < 1 ? first : second)["count"]++,
    made,
    first.n,
    second.n,
  );
}
