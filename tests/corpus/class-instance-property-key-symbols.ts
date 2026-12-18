// A class instance used as a property key converts with ToPrimitive: a
// declared [Symbol.toPrimitive] answers the key before any toString, and a
// declared [Symbol.toStringTag] changes the "[object ...]" a plain instance
// spells. Neither is answerable as the constant "[object Object]", and a
// subclass's declaration answers for an instance typed as its base.
//
// Object.prototype.hasOwnProperty takes a PropertyKey, so the instances are
// asserted `never` to hand them to the parameter; the values are live
// instances at run time, which is all Node's ToPropertyKey sees.
class Key {
  [Symbol.toPrimitive](hint: string): string {
    return hint === "string" ? "a" : "b";
  }
}

class Tagged {
  get [Symbol.toStringTag](): string {
    return "Tagged";
  }
}

class Plain {}

class InheritsConversion extends Key {}

class TaggedSubclass extends Plain {
  get [Symbol.toStringTag](): string {
    return "TaggedSubclass";
  }
}

class Throwing {
  [Symbol.toPrimitive](): string {
    throw new RangeError("conversion refused");
  }
}

// A table of handlers: a record that may hold its own entries for the
// inherited methods.
const dict: Record<string, (n: number) => number> = {
  a: () => 1,
  b: () => 2,
  "[object Tagged]": () => 3,
  "[object TaggedSubclass]": () => 4,
};
// A class that declares neither symbol keeps Object.prototype.toString's
// "[object Object]".
const folds: Record<string, (n: number) => number> = { "[object Object]": () => 1 };

function described(run: () => boolean): string {
  try {
    return String(run());
  } catch (error) {
    return (error as Error).name + ": " + (error as Error).message;
  }
}

console.log(described(() => dict.hasOwnProperty(new Key() as never)));
console.log(described(() => dict.propertyIsEnumerable(new Key() as never)));

console.log(described(() => dict.hasOwnProperty(new Tagged() as never)));

console.log(described(() => folds.hasOwnProperty(new Plain() as never)));
console.log(described(() => folds.propertyIsEnumerable(new Plain() as never)));

// An inherited conversion answers for an instance typed as the subclass, and
// a subclass's own tag answers for an instance typed as its base.
const asSubclass: Key = new InheritsConversion();
const asBase: Plain = new TaggedSubclass();
console.log(described(() => dict.hasOwnProperty(asSubclass as never)));
console.log(described(() => dict.hasOwnProperty(asBase as never)));

// The conversion's own throw propagates out of the key.
console.log(described(() => dict.hasOwnProperty(new Throwing() as never)));
