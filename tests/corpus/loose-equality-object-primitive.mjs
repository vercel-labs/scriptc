function show(label, value) {
  console.log(label, value);
}

const numberish = { valueOf: () => 5 };
const stringish = { toString: () => "abc" };
const both = { valueOf: () => 7, toString: () => "x" };
const toPrim = { [Symbol.toPrimitive]: (hint) => `p:${hint}` };
const symbolic = { [Symbol.toPrimitive]: () => 9 };
const thrower = {
  valueOf() {
    throw new Error("boom");
  },
};
const bad = { valueOf: () => ({}), toString: () => ({}) };

show("num vs plain", numberish == 5);
show("string vs plain", stringish == "abc");
show("prefer valueOf", both == 7);
show("toPrimitive hint", toPrim == "p:default");
show("toPrimitive number", symbolic == 9);
show("true == object", { valueOf: () => 1 } == true);
show("null vs object", numberish == null);
show("undefined vs object", numberish == undefined);
show("symbol primitive vs obj", { [Symbol.toPrimitive]: () => Symbol.for("s") } == Symbol.for("s"));
show("array vs string", ["a", "b"] == "a,b");
show("array vs number", [5] == 5);
show("empty array vs number", [] == 0);
show("date vs string", new Date(0) == new Date(0).toString());
show("bigint", { valueOf: () => 10n } == 10n);
try {
  show("thrower", thrower == 1);
} catch (error) {
  show("thrower threw", error.message);
}
try {
  show("bad", bad == 1);
} catch (error) {
  show("bad threw", `${error.constructor.name} ${error.code} ${error.message}`);
}
class Point {
  x = 0;
  valueOf() {
    return this.x;
  }
}
const point = new Point();
point.x = 3;
show("class instance", point == 3);
show("class instance string", point == "3");
show("negated", point != 4);
