// A method whose signature has no checked-dynamic form (a parameter of a
// record type that declares an accessor) still has a slot on its class's
// prototype. Typed calls, `super` calls and typed reads look the slot up as
// Node does: an override stops the lookup, and a replaced, deleted or
// reassigned slot is visible to every later call.
interface Page {
  get size(): number;
}
const page: Page = {
  get size() {
    return 3;
  },
};

// A computed key that can be any string makes every method replaceable.
function define(target: any, key: string): void {
  Object.defineProperty(target, key, { get: () => "own" });
}
const handle: Record<string, unknown> = {};
define(handle, "value");
console.log(handle["value"]);

class A {
  show(p: Page): number {
    return p.size;
  }
}
class B extends A {
  override show(p: Page): number {
    return super.show(p) + 10;
  }
}
class C extends B {
  override show(p: Page): number {
    return super.show(p) + 100;
  }
}
class D extends A {
  x = 1;
}

const all: A[] = [new A(), new B(), new C(), new D()];
const run = (label: string): void => console.log(label, all.map((o) => o.show(page)).join());
run("declared");
for (const o of all) (o as any).extra = 1;
run("own property");
const shown = all.map((o) => o.show);
console.log("read", shown.map((f) => typeof f).join(), shown.length);
const original = (A.prototype as any).show;
(A.prototype as any).show = (): number => 50;
run("base replaced");
(A.prototype as any).show = original;
run("base restored");
(C.prototype as any).show = original;
run("reassigned to the base method");
delete (C.prototype as any).show;
run("deleted");
const last = all[2]!;
(last as any).show = (): number => 7;
run("own method");
console.log(typeof original, original.name, original.length, original === (new D() as any).show);

// Defaults, rest parameters, async and void methods; arguments run once.
const log: string[] = [];
function note<T>(name: string, value: T): T {
  log.push(name);
  return value;
}
class Args {
  show(p: Page, k = 5, ...rest: string[]): string {
    return p.size + ":" + k + ":" + rest.join("|");
  }
  async wait(p: Page): Promise<number> {
    await null;
    return p.size;
  }
  keep(p: Page): void {
    log.push("keep " + p.size);
  }
}
class MoreArgs extends Args {
  override show(p: Page, k = 6, ...rest: string[]): string {
    return "more " + super.show(p, k, ...rest);
  }
  override async wait(p: Page): Promise<number> {
    return 1 + (await super.wait(p));
  }
  override keep(p: Page): void {
    super.keep(p);
    log.push("more");
  }
}
for (const o of [new Args(), new MoreArgs()] as Args[]) {
  (o as any).extra = 1;
  console.log(note("receiver", o).show(note("page", page)));
  console.log(o.show(page, note("k", 1), note("rest", "a"), ...["b", "c"]));
  o.keep(page);
  console.log(await o.wait(page));
}
console.log(log.join());

// An abstract declaration has no slot; a method that returns `this` keeps
// the receiver's class.
abstract class Shape {
  abstract show(p: Page): number;
  twice(): number {
    return this.show(page) * 2;
  }
}
class Square extends Shape {
  show(p: Page): number {
    return p.size * p.size;
  }
}
const shape: Shape = new Square();
(shape as any).extra = 1;
console.log(shape.show(page), shape.twice());
class Chain {
  n = 1;
  add(p: Page): this {
    this.n += p.size;
    return this;
  }
}
class LongChain extends Chain {
  m = 2;
  override add(p: Page): this {
    this.m++;
    return super.add(p);
  }
}
const chain = new LongChain();
(chain as any).extra = 1;
console.log(chain.add(page).add(page).m, chain.n);
