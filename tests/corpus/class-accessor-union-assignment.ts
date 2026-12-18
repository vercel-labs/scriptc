// Assignment through a class accessor when the receiver is a union type:
// every arm declares the member, as a get/set accessor or a data field, and
// the write dispatches on the union's tag so the arm's own setter (or slot)
// takes the value, as Node's [[Set]] walks the object the union holds. Covers
// compound assignment, ++/--, the assignment's value, the receiver and right
// side evaluated once in order, inherited accessors, a plain-field arm, a
// throwing setter arm, and the bracket spelling. Node is the oracle.
const trace: string[] = [];

class Accessor {
  #p = 0;
  get p(): number {
    trace.push("getAccessor");
    return this.#p;
  }
  set p(next: number) {
    trace.push(`setAccessor:${next}`);
    this.#p = next;
  }
}

class Doubler {
  #p = 10;
  get p(): number {
    trace.push("getDoubler");
    return this.#p;
  }
  set p(next: number) {
    trace.push(`setDoubler:${next}`);
    this.#p = next * 2;
  }
}

class Field {
  p = 100;
}

function pick(which: "accessor" | "doubler" | "field"): Accessor | Doubler | Field {
  trace.push(`pick:${which}`);
  if (which === "accessor") return new Accessor();
  if (which === "doubler") return new Doubler();
  return new Field();
}

function rhs(): number {
  trace.push("rhs");
  return 3;
}

// simple assignment dispatches on the tag; the expression yields the value
{
  const a = pick("accessor");
  const b = pick("doubler");
  const c = pick("field");
  const ra = (a.p = 5);
  const rb = (b.p = 5);
  const rc = (c.p = 5);
  console.log(ra, rb, rc);
  console.log((a as Accessor).p, (b as Doubler).p, (c as Field).p);
  console.log(trace.join(","));
}

// compound assignment: getter, right side, setter, once each
{
  trace.length = 0;
  const a = pick("accessor");
  a.p += rhs();
  const b = pick("doubler");
  b.p += rhs();
  const c = pick("field");
  c.p += rhs();
  console.log(trace.join(","));
  console.log((a as Accessor).p, (b as Doubler).p, (c as Field).p);
}

// ++/-- yield the old or the new value through the arm's own pair
{
  trace.length = 0;
  const a = pick("accessor");
  const b = pick("doubler");
  const c = pick("field");
  console.log(a.p++, b.p++, c.p++);
  console.log(++a.p, ++b.p, ++c.p);
  console.log((a as Accessor).p, (b as Doubler).p, (c as Field).p);
  console.log(trace.join(","));
}

// the receiver expression runs once, before the right side
{
  trace.length = 0;
  const value = pick("accessor").p + 1;
  trace.push(`value:${value}`);
  const assigned = (pick("accessor").p += rhs());
  console.log(assigned, trace.join(","));
}

// inherited accessors across the arms
{
  trace.length = 0;
  class Base {
    #p = 1;
    get p(): number {
      trace.push("getBase");
      return this.#p;
    }
    set p(next: number) {
      trace.push(`setBase:${next}`);
      this.#p = next;
    }
  }
  class Left extends Base {}
  class Right extends Base {}
  function pickSide(left: boolean): Left | Right {
    return left ? new Left() : new Right();
  }
  const left = pickSide(true);
  const right = pickSide(false);
  left.p = 4;
  right.p += 2;
  right.p++;
  console.log((left as Left).p, (right as Right).p, trace.join(","));
}

// a throwing setter on one arm reaches the caller
{
  class Plain {
    p = 1;
  }
  class Guarded {
    set p(next: number) {
      throw new RangeError(`guarded:${next}`);
    }
  }
  function pickGuarded(guarded: boolean): Plain | Guarded {
    return guarded ? new Guarded() : new Plain();
  }
  const plain = pickGuarded(false);
  plain.p = 7;
  console.log((plain as Plain).p);
  try {
    pickGuarded(true).p = 8;
    console.log("no");
  } catch (e) {
    console.log((e as Error).message);
  }
}

// the bracket spelling names the same member on a union receiver
{
  trace.length = 0;
  const a = pick("accessor");
  const b = pick("doubler");
  a["p"] = 2;
  a["p"] += 1;
  a["p"]++;
  b["p"] = 3;
  b["p"] += 2;
  console.log((a as Accessor).p, (b as Doubler).p, trace.join(","));
}
