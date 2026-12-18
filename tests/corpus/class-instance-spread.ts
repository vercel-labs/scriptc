// Object spread of class instances: the instance's own enumerable
// properties copy, in their own-key order, and a declared target shape takes
// the fields it shares. Prototype methods and accessors are not own
// properties, so they never copy. Object.keys/values/entries over the
// instance read the same own enumerable set.

class Point {
  x = 1;
  y = 2;
  sum(): number {
    return this.x + this.y;
  }
  get diagonal(): number {
    return this.x * this.x + this.y * this.y;
  }
}
const point = new Point();
console.log(JSON.stringify({ ...point }));
console.log(Object.keys(point).join(","), Object.values(point).join(","));

// An Error's own enumerable properties are the ones the program added:
// name, message and stack are own but non-enumerable (or inherited).
const err = new Error("boom");
(err as any).custom = 5;
console.log(Object.keys(err).join(","), Object.values(err).join(","));
console.log(
  Object.entries(err)
    .map(([k, v]) => `${k}=${v}`)
    .join(","),
);

// The formatter idiom: spread the instance, then write the fields the type
// declares from the instance's own reads.
const formatted = { ...err, name: err.name, message: err.message };
console.log(JSON.stringify(formatted));

// An index-signature target keeps every own enumerable key.
const indexed: Record<string, unknown> = { ...err };
console.log(JSON.stringify(indexed));

// A subclass's class field is own and enumerable; the base's name/message
// stay non-enumerable.
class HttpError extends Error {
  status = 404;
}
const http = new HttpError("not found");
console.log(JSON.stringify({ ...http, name: http.name, message: http.message }));
console.log(Object.keys(http).join(","));

// A generic class instantiates its field types per use, and a spread of the
// instance copies the instantiated fields.
class Box<T> {
  value: T;
  constructor(value: T) {
    this.value = value;
  }
}
console.log(JSON.stringify({ ...new Box("v") }));

// An accessor declared with `get` lives on the prototype, so a spread of the
// instance leaves it out.
class Counter {
  count = 1;
  get doubled(): number {
    return this.count * 2;
  }
}
console.log(JSON.stringify({ ...new Counter() }));
