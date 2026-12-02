// A JSDoc record of class arms read with a key it may not hold: the lowering
// keeps the missing key's undefined in the read's type, while the checker
// types the value as the class arms alone. A helper the checker sees the
// class pair for can still receive that undefined at run time (three.js's
// raycasting hands a geometry's absent attribute to a helper that checks
// it). A narrowed argument keeps the stored union when the arm the checker
// dropped is a unit type.
class Attr {
  constructor(name) {
    this.name = name;
  }
}
class Interleaved {
  constructor(name) {
    this.name = name;
  }
}
class Third {
  constructor(name) {
    this.name = name;
  }
}

function report(first) {
  if (first) console.log("value", first.name);
  else console.log("absent");
}

class Geometry {
  constructor() {
    /** @type {Object<string,(Attr|Interleaved)>} */
    this.attributes = { position: new Attr("position") };
  }
  run() {
    const position = this.attributes.position;
    const uv = this.attributes.uv;
    report(position);
    report(uv);
  }
}
new Geometry().run();

// Several classes beside the unit arm keep the same answer.
class WideSlots {
  constructor() {
    /** @type {Object<string,(Attr|Interleaved|Third)>} */
    this.slots = { a: new Third("third") };
  }
  run() {
    const a = this.slots.a;
    const missing = this.slots.missing;
    report(a);
    report(missing);
  }
}
new WideSlots().run();

// A guarded null narrowing: the value is present where it is passed, and the
// stored union's null arm stays representable without a trapping retag.
class Slotted {
  constructor() {
    /** @type {Attr | Interleaved | null} */
    this.slot = null;
  }
  run(flag) {
    this.slot = flag ? new Interleaved("guarded") : null;
    if (this.slot !== null) {
      report(this.slot);
    } else {
      console.log("slot null");
    }
  }
}
new Slotted().run(true);
new Slotted().run(false);
