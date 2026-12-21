const pairs = (): any[] => [["a", 1], ["b", 2]];
const values = (): any[] => ["a", "b"];
const proto = Object.getPrototypeOf([1, 2][Symbol.iterator]()) as any;
const original = proto.next;
let calls = 0;
let throwAt = 0;
proto.next = function (this: unknown) {
  calls++;
  if (throwAt && calls === throwAt) throw new Error("next-boom");
  return original.call(this);
};

console.log("fromEntries", JSON.stringify(Object.fromEntries(pairs())), "calls", calls);
console.log("map", JSON.stringify(Array.from(new Map(pairs()))), "calls", calls);
console.log("set", JSON.stringify(Array.from(new Set(values()))), "calls", calls);
const key = { k: 1 };
console.log("weakmap", String(new WeakMap([[key, 1]]) instanceof WeakMap), "calls", calls);
console.log("weakset", String(new WeakSet([key]) instanceof WeakSet), "calls", calls);
const growing: any[] = [];
growing.push({
  get 0() {
    growing.push(["late", 9]);
    return "a";
  },
  get 1() {
    return 1;
  },
});
console.log("appended", JSON.stringify(Object.fromEntries(growing)), "calls", calls);
const growingMap = new Map(growing.slice(0, 1));
console.log("appendedMap", JSON.stringify(Array.from(growingMap)), "calls", calls);
const attempt = (label: string, run: () => unknown): void => {
  try {
    console.log(label, "returned", JSON.stringify(run()));
  } catch (error) {
    console.log(label, "threw", (error as Error).constructor.name, JSON.stringify((error as Error).message));
  }
};
throwAt = calls + 2;
attempt("throwingNext", () => Object.fromEntries(pairs()));
throwAt = 0;
const badKey = (): any[] => [
  {
    get 0() {
      throw new Error("key-boom");
    },
    get 1() {
      return 1;
    },
  },
];
attempt("throwingKey", () => Object.fromEntries(badKey()));
const badValue = (): any[] => [
  {
    get 0() {
      return "a";
    },
    get 1() {
      throw new Error("value-boom");
    },
  },
];
attempt("throwingValue", () => Object.fromEntries(badValue()));
const five = (): any[] => [5];
attempt("nonObjectEntry", () => Object.fromEntries(five()));
const returns: string[] = [];
const custom = {
  [Symbol.iterator]() {
    let i = 0;
    return {
      next() {
        i++;
        if (i === 2) throw new Error("iter-boom");
        return { value: ["k" + i, i], done: false };
      },
      return() {
        returns.push("return");
        return { done: true };
      },
    };
  },
};
attempt("customIterable", () => Object.fromEntries(custom as any));
console.log("returnCalled", JSON.stringify(returns));
proto.next = original;
console.log("restored", JSON.stringify(Object.fromEntries(pairs())), "calls", calls);
