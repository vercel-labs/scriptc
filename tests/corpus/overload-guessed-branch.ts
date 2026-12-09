// An overloaded call whose argument the checker leaves untyped resolves to
// the first overload that accepts `any`, while the one implementation may
// build any of the overloads' values. The call's result is checked-dynamic,
// and so is a binding, branch or return the checker would otherwise type
// with the guessed overload's return: `cond ? createElement(tag) :
// createTextNode(text)` holds whichever arm ran. Each use converts the
// value to the type it needs, as Node runs it.
class Base {
  tag: string;
  constructor(tag: string) {
    this.tag = tag;
  }
}
class Anchor extends Base {
  href = "href";
}
class Table extends Base {
  rows = 0;
}
class Text {
  data: string;
  constructor(data: string) {
    this.data = data;
  }
}

// The DOM shape: literal-keyed overloads name each element's own class,
// the general overload answers a plain element, and the one implementation
// promises `any` because the tag picks the class at run time.
class ElementFactory {
  createElement(tag: "a"): Anchor;
  createElement(tag: "table"): Table;
  createElement(tag: string): Base;
  createElement(tag: string): any {
    return tag === "a" ? new Anchor(tag) : tag === "table" ? new Table(tag) : new Base(tag);
  }
  createTextNode(data: string): Text {
    return new Text(data);
  }
}
const factory = new ElementFactory();

// An untyped tag (the shape an untyped helper passes from its test data)
// picks the first overload by the checker, but the value may be any class.
function buildFromTag(tag: any, asText: boolean) {
  let node = asText ? factory.createTextNode(String(tag)) : factory.createElement(tag);
  return node;
}

function buildPair(tag: any, cond: boolean) {
  const node = cond ? factory.createElement(tag) : factory.createTextNode(String(tag));
  return node;
}

const table = buildFromTag("table", false);
console.log("untyped", table instanceof Table, table instanceof Base, table instanceof Text);
const pair = buildPair("table", true);
console.log("branch", pair instanceof Table, pair instanceof Base, pair instanceof Text);
console.log("typed branch", buildPair("a", true) instanceof Anchor);

// The checked types still resolve the way the checker picks them: a string
// variable takes the general overload, a literal its own class.
const tag: string = "table";
console.log("string", factory.createElement(tag) instanceof Base);
console.log("literal", factory.createElement("a") instanceof Anchor, factory.createElement("table") instanceof Table);

// A union of literal tags is not assignable to either literal overload, so
// the general overload answers at the union of the two classes' base.
function make(tag: "a" | "table"): Base {
  return factory.createElement(tag);
}
console.log("union tags", make("a").tag, make("table").tag);
