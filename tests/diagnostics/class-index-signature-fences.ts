// A class index signature with a `string` or `number` key compiles: a name
// the class does not declare is an own property of the instance, and a
// typed value reads undefined when it is missing (corpus 9361, 9362,
// class-index-signature-values). What stays refused, by name: instance
// fields in a subclass of a class with a signature, since Node creates them
// after the properties the base constructor added, and a compiled instance
// lists declared fields first.
class Open {
  id = 1;
  [key: string]: any;
  constructor() {
    this.added = true;
  }
}
class Closed extends Open {
  own = 2;
}
console.log(new Closed().own);

// A write through the signature that can run before the declared fields all
// exist: Node lists that property before the later fields, a compiled
// instance lists declared fields first. It can run that early from a field
// initializer that mentions `this` or calls something,
class Ledger {
  [key: string]: unknown;
  opened = this.stamp("early");
  closed = 2;
  stamp(name: string): number {
    this[name] = true;
    return 1;
  }
}
const ledger = new Ledger();
console.log(Object.keys(ledger).join(","));
// directly in an initializer, or in the last one,
class Tally {
  [key: string]: unknown;
  first = 1;
  second = (this.late = true) ? 2 : 0;
}
const tally = new Tally();
console.log(Object.keys(tally).join(","));
// from a base class's initializer, through a method the class overrides,
class Shelf {
  top = this.label("early");
  bottom = 2;
  label(name: string): number {
    return name.length;
  }
}
class OpenShelf extends Shelf {
  [key: string]: unknown;
  label(name: string): number {
    this[name] = true;
    return 1;
  }
}
const shelf = new OpenShelf();
console.log(Object.keys(shelf).join(","));
// and from a base constructor that calls out while the class still has
// fields to define.
class Drawer {
  constructor() {
    this.fill();
  }
  fill(): void {}
}
class OpenDrawer extends Drawer {
  depth = 3;
  [key: string]: unknown;
  fill(): void {
    this.filled = true;
  }
}
const drawer = new OpenDrawer();
console.log(Object.keys(drawer).join(","));

// Updates in place, deletes and calls through the signature have no
// lowering yet; each is refused where it is written. A spread lowers (the
// instance copies its own enumerable properties), but inspecting a declared
// shape with an index signature is still refused.
const open = new Open();
open.hits = 1;
open.hits += 1;
open.hits++;
delete open.hits;
open.run = (): number => 1;
console.log(open.run());
console.log({ ...open });
