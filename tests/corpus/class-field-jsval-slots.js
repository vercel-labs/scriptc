// Untyped class fields that methods update with numbers hold NaN-boxed
// words: numeric updates in loops, fields that also hold objects, arrays,
// functions, strings, BigInts, booleans, null and undefined (identity kept),
// NaN and -0, subclasses that share the fields, writes and reads through
// untyped references, views of the instance (printing, JSON, keys, for-in,
// Object.assign into the instance), and cycles through a field.
class Point {
  constructor(x, y) {
    this.x = x;
    this.y = y;
  }
  move(dx, dy) {
    this.x += dx;
    this.y -= dy;
    return this;
  }
  scale(k) {
    this.x *= k;
    this.y = this.y * k;
    return this;
  }
  norm() {
    return Math.abs(this.x) + Math.abs(this.y);
  }
  put(v) {
    this.x = v;
    return this;
  }
}
class Labeled extends Point {
  constructor(x, y, label, hits) {
    super(x, y);
    this.label = label;
    this.hits = hits;
  }
  move(dx, dy) {
    super.move(dx, dy);
    this.hits = this.hits + 1;
    return this;
  }
}
class Holder {
  constructor(value, spare) {
    this.value = value;
    this.spare = spare;
  }
  bump(n) {
    for (let i = 0; i < n; i++) this.value += i % 3;
    return this.value;
  }
  put(v) {
    this.value = v;
    return this;
  }
}

function make(i) {
  return i % 2 ? new Labeled(i, -i, "p" + i, 0) : new Point(i * 0.5, i);
}
function drive(points, rounds) {
  let sum = 0;
  for (let r = 0; r < rounds; r++) {
    const p = points[r & 15];
    p.move((r % 5) - 2, (r % 3) - 1);
    if (r % 7 === 0) p.scale(r % 2 ? 0.5 : 2);
    if (p.x > 1e6 || p.x < -1e6) p.x = 1;
    if (p.y > 1e6 || p.y < -1e6) p.y = -1;
    sum += p.norm();
  }
  return sum;
}
function describe(p) {
  return [p.constructor.name, p.x, p.y, p.label, p.hits].join(" ");
}
const points = [];
for (let i = 0; i < 16; i++) points.push(make(i));
console.log(drive(points, 4000).toFixed(3));
for (let i = 0; i < 4; i++) console.log(describe(points[i]));

// Every kind of value through the same slot.
function roundTrip(point, value) {
  const back = point.put(value).x;
  return [back === value, typeof back, String(back)].join(" ");
}
function bumped(holder, n) {
  return holder.bump(n);
}
const holders = [new Holder(0, undefined), new Holder(1.5, null)];
console.log(bumped(holders[0], 1000), bumped(holders[1], 7));
const target = make(5);
const obj = { tag: "o" };
const arr = [1, 2, 3];
const fn = (a) => a * 2;
console.log(roundTrip(target, obj), target.x.tag);
console.log(roundTrip(target, arr), target.x.length);
console.log(roundTrip(target, fn));
const held = target.x;
console.log(held === fn, held(21));
console.log(roundTrip(target, "str"), target.move(1, 1).x);
console.log(roundTrip(target, 12345678901234567890n));
console.log(roundTrip(target, true), roundTrip(target, false), target.move(1, 1).x);
console.log(roundTrip(target, null), roundTrip(target, undefined), target.move(1, 1).x);
console.log(roundTrip(target, NaN), Number.isNaN(target.x));
console.log(roundTrip(target, -0), Object.is(target.x, -0), 1 / target.x);
console.log(roundTrip(target, 2 ** 53 + 2), target.move(-1, 0).x, target.hits);
holders[0].put("7");
console.log(bumped(holders[0], 3), holders[1].spare, holders[0].spare);

// Views of an instance.
function views(v) {
  console.log(v);
  console.log(JSON.stringify(v), Object.keys(v).join(","));
  Object.assign(v, { x: 10, y: "twenty" });
  console.log(v.x, v.y, v.norm());
  v.move(1, 1);
  console.log(v.x, v.y, v.hits);
  const keys = [];
  for (const k in v) keys.push(k + "=" + String(v[k]));
  console.log(keys.join(" "));
}
views(make(3).move(1, 1));
views(make(4));

// Drop intact cycles. The sanitized corpus lane checks that the collector
// frees the nodes and releases the heap strings and BigInts in their slots.
class CycleNode {
  constructor(value) {
    this.link = value;
    this.text = value;
    this.big = value;
  }
}
function cycles(n) {
  let made = 0;
  for (let i = 0; i < n; i++) {
    const a = new CycleNode(0);
    const b = new CycleNode(0);
    // The numeric updates make all three dynamic fields use JSVal slots.
    for (let j = 0; j < 2; j++) {
      a.link += j;
      a.text += j;
      a.big += j;
    }
    a.link = b;
    b.link = a;
    // Direct writes put the allocated payloads in the slots without dyn cells.
    a.text = "cycle payload " + String(i);
    a.big = 12345678901234567890n + BigInt(i);
    if (
      a.link.link === a &&
      a.text === "cycle payload " + String(i) &&
      a.big === 12345678901234567890n + BigInt(i)
    ) {
      made++;
    }
  }
  return made;
}
console.log(cycles(3000));

// Untyped references read and write the same fields.
function poke(target, key, value) {
  target[key] = value;
  return target[key];
}
const q = make(2);
console.log(poke(q, "x", 9), poke(q, "y", obj) === obj, q.move(1, 0).x);
console.log(String(q.y), q.norm());
