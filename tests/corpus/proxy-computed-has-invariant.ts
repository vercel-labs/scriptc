// A computed key (any) reaches the dynamic has probe. A false trap result
// for a present property on a non-extensible target names the key in Node's
// message, for strings and symbols alike; an absent key answers false.
function probe(key: any, proxy: any): string {
  try {
    return String(key in proxy);
  } catch (error: any) {
    return (error as Error).message;
  }
}

const stringTarget: any = { present: 1 };
Object.preventExtensions(stringTarget);
const stringProxy: any = new Proxy(stringTarget, { has: () => false });
const computedString: any = "present";
console.log(probe(computedString, stringProxy));

const symbolKey = Symbol("present");
const symbolTarget: any = {};
symbolTarget[symbolKey] = 1;
Object.preventExtensions(symbolTarget);
const symbolProxy: any = new Proxy(symbolTarget, { has: () => false });
console.log(probe(symbolKey, symbolProxy));

const absentTarget: any = Object.preventExtensions({});
const absentProxy: any = new Proxy(absentTarget, { has: () => false });
const absentString: any = "missing";
const absentSymbol: any = Symbol("missing");
console.log(probe(absentString, absentProxy), probe(absentSymbol, absentProxy));
