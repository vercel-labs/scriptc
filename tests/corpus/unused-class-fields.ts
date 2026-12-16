// Whole-program field elision: a field no read names and no enumeration
// surface can see is dropped with its stores, while fields a read, Object.keys,
// a presence test or an untyped value reaches keep their slots and order.
class Counter {
  hits = 0;
  misses = 0;
  #secret = 41;
  constructor(start: number) {
    this.hits = start;
  }
  bump(): void {
    this.hits += 1;
  }
  secret(): number {
    return this.#secret + 1;
  }
}

class Public {
  kept = "kept";
  unused = "unused";
  constructor(kept: string) {
    this.kept = kept;
  }
}

const counter = new Counter(2);
counter.bump();
console.log(counter.hits, counter.secret());

const listed = new Public("shown");
console.log(Object.keys(listed).join(","), "unused" in listed, listed.kept);

class Derived extends Counter {
  note = "note";
  tail = "tail";
  describe(): string {
    return `${this.hits}:${this.note}`;
  }
}
const derived = new Derived(1);
console.log(derived.describe(), derived.secret(), Object.keys(derived).join(","));

const seen: unknown = new Public("opaque");
console.log(typeof seen);

console.log(Object.getOwnPropertyDescriptor(listed, "unused")?.value);
console.log(Reflect.has(listed, "unused"));

// A field read only by an expression-position increment keeps its slot.
class Ticker {
  count = 1;
}
const ticker = new Ticker();
console.log(ticker.count++);
console.log(ticker.count);

// A record type that lives only in a value position survives field pruning.
class Payload {
  unused = 1;
}
console.log(new Payload() instanceof Payload, JSON.stringify({ alpha: 1 }));

// A field read only through a shared-field union projection keeps its slot.
class Alpha {
  kind = 1;
}
class Beta {
  kind = 2;
}
const shared: Alpha | Beta = process.argv.length > 0 ? new Alpha() : new Beta();
console.log(shared.kind);

// A record type reached only through a live record's index value survives.
class Holder {
  unused = 1;
}
const table: { [key: string]: { deep: number } } = { a: { deep: 1 } };
console.log(new Holder() instanceof Holder, table["a"]?.deep);
