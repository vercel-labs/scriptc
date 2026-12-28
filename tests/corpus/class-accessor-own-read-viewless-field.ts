// A definition through an untyped receiver with a computed key may name any
// accessor of any class, so every typed read of a getter first asks the
// instance for an own property of that name. That question reads the
// instance's own properties only: it works for a class with a field that has
// no untyped view (here, a record type that declares an accessor).
interface Page {
  readonly items: string[];
  get size(): number;
}

class Rows {
  private page: Page | null = null;
  private seen = 0;
  protected readonly names: string[];
  constructor(names: string[]) {
    this.names = names;
  }
  get value(): string[] {
    this.seen++;
    return this.names;
  }
  get reads(): number {
    return this.seen;
  }
  show(page: Page): void {
    this.page = page;
  }
  get size(): number {
    return this.page === null ? -1 : this.page.size;
  }
}

class CountedRows extends Rows {
  override get size(): number {
    return super.size + this.names.length;
  }
}

class Plain {
  #v = 1;
  get value(): number {
    return this.#v;
  }
}

function define(target: any, key: string, descriptor: PropertyDescriptor): void {
  Object.defineProperty(target, key, descriptor);
}

const rows = new Rows(["a", "b"]);
console.log(rows.value.join(), rows.size, rows.reads);
const items = ["x", "y", "z"];
rows.show({
  items,
  get size() {
    return items.length;
  },
});
console.log(rows.value.length, rows.size, rows.reads);

const counted: Rows = new CountedRows(["c"]);
console.log(counted.value[0], counted.size, counted.reads);

// The guard still finds a property the program did define.
const data = new Plain();
define(data, "value", { value: 42 });
const accessor = new Plain();
define(accessor, "value", {
  get(this: Plain) {
    return this === accessor ? 7 : -1;
  },
});
console.log(data.value, accessor.value, new Plain().value);

const handle: Record<string, unknown> = {};
define(handle, "value", { get: () => "own" });
console.log(handle["value"]);
