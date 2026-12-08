// A call with a UNION of literals resolves to the generic overload, whose
// return is the union of the tag map's values. The implementation answers
// the base class, so the result is built as the union by checking which arm
// class the value is, the same check `x instanceof Anchor` makes. A value
// that is no arm has no arm layout and throws the assertion's TypeError.
interface TagMap {
  a: Anchor;
  b: Canvas;
}

class Base {
  tag: string;
  constructor(tag: string) {
    this.tag = tag;
  }
}
class Anchor extends Base {
  href = "href";
}
class Canvas extends Base {
  width = 1;
}

function create<K extends keyof TagMap>(tag: K): TagMap[K];
function create(tag: string): Base;
function create(tag: string): Base {
  return tag === "a" ? new Anchor(tag) : new Canvas(tag);
}

// A string variable keeps the general overload.
const tag: string = "a";
const general = create(tag);
console.log("general", general instanceof Anchor, general instanceof Canvas, general.tag);

// A literal selects the generic overload's instantiation.
const anchor = create("a");
const canvas = create("b");
console.log("literal", anchor.href, canvas.width, anchor instanceof Anchor, canvas instanceof Canvas);

// A union of literals instantiates the generic overload with the union.
function useBoth(tags: "a" | "b"): void {
  const element = create(tags);
  console.log("union", element.tag, element instanceof Anchor, element instanceof Canvas);
}
useBoth("a");
useBoth("b");
