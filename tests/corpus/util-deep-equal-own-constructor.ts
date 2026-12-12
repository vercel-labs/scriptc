// util.isDeepStrictEqual's strict constructor gate: `constructor` is read with
// a Get, so an own accessor's getter runs with the object as `this` and an own
// function value takes part like any other. An own `constructor` keeps its
// place in the key check, and the gate compares the two prototypes unless the
// value is a built-in constructor or a defined one the first object inherits.
import { isDeepStrictEqual as equal } from "node:util";

const show = (label: string, value: unknown): void => {
  console.log(`${label}: ${String(value)}`);
};

const attempt = (label: string, run: () => boolean): void => {
  try {
    show(label, run());
  } catch (error: any) {
    show(label, `threw ${error.name}: ${error.message}`);
  }
};

class Holder {
  constructor() {
    (this as any).x = 1;
  }
}
class Other {
  constructor() {
    (this as any).x = 1;
  }
}
function First(): void {}
function Second(): void {}

attempt("own-same-function", () => equal({ x: 1, constructor: First }, { x: 1, constructor: First }));
attempt("own-different-functions", () => equal({ x: 1, constructor: First }, { x: 1, constructor: Second }));
attempt("own-function-vs-missing", () => equal({ x: 1, constructor: First }, { x: 1 }));
attempt("own-function-vs-class", () => equal({ x: 1, constructor: First }, new Holder()));
attempt("own-object-values", () => equal({ x: 1, constructor: {} }, { x: 1, constructor: {} }));
attempt("own-undefined", () => equal({ x: 1, constructor: undefined }, { x: 1, constructor: undefined }));
attempt("own-undefined-vs-missing", () => equal({ x: 1, constructor: undefined }, { x: 1 }));
attempt("own-null", () => equal({ x: 1, constructor: null }, { x: 1, constructor: null }));
attempt("own-object-constructor", () => equal({ x: 1, constructor: Object }, { x: 1, constructor: Object }));
attempt("own-object-vs-function-constructor", () =>
  equal({ x: 1, constructor: Object }, { x: 1, constructor: First }),
);
attempt("own-function-vs-object-constructor", () =>
  equal({ x: 1, constructor: First }, { x: 1, constructor: Object }),
);
attempt("inherited-undefined-vs-missing", () => {
  const left = Object.create({ constructor: undefined });
  left.x = 1;
  return equal(left, { x: 1 });
});
attempt("null-proto-vs-object-proto", () => {
  const left = Object.create(null);
  left.x = 1;
  left.constructor = First;
  return equal(left, { x: 1, constructor: First });
});

const plainA = { reads: 0 };
const plainB = { reads: 0 };
const functionPair = (value: () => void, counter: { reads: number }): any => ({
  x: 1,
  get constructor() {
    counter.reads += 1;
    return value;
  },
});
attempt("own-accessor-functions", () => equal(functionPair(First, plainA), functionPair(Second, plainB)));
show("own-accessor-function-reads", `${plainA.reads}/${plainB.reads}`);

const undefinedAccessor = (): any => ({
  x: 1,
  get constructor() {
    return undefined;
  },
});
attempt("own-accessor-undefined", () => equal(undefinedAccessor(), { x: 1 }));
attempt("own-accessor-values-differ", () => {
  const numbers = (value: number): any => ({
    x: 1,
    get constructor() {
      return value;
    },
  });
  return equal(numbers(1), numbers(2));
});
attempt("own-accessor-thews", () => {
  const object: any = {
    x: 1,
    get constructor(): any {
      throw new RangeError("constructor-boom");
    },
  };
  return equal(object, { x: 1 });
});
attempt("own-accessor-vs-data", () =>
  equal(functionPair(First, { reads: 0 }), { x: 1, constructor: First }),
);

attempt("class-instances", () => equal(new Holder(), new Holder()));
attempt("class-instances-differ", () => equal(new Holder(), new Other()));
attempt("class-vs-plain-record", () => equal(new Holder(), { x: 1 }));
attempt("errors", () => equal(new TypeError("boom"), new TypeError("boom")));
attempt("error-classes-differ", () => equal(new TypeError("boom"), new RangeError("boom")));
