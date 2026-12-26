// Inline object-literal handlers in TypeScript, including a handler declared
// with the standard ProxyHandler type or returned from a function. Trap
// parameters receive the live values the Proxy passes, so a write through a
// trap reaches the target instead of a copied record.
interface Counter {
  hits: number;
}

const target: any = { hits: 1 };
const handler: ProxyHandler<Counter> = {
  get(t, key) {
    return key === "hits" ? t.hits * 2 : undefined;
  },
  set(t, key, value) {
    if (key !== "hits") return false;
    t.hits = value;
    return true;
  },
};
const doubled = new Proxy(target, handler);
console.log(doubled.hits, target.hits);
doubled.hits = 5;
console.log(doubled.hits, target.hits);

function makeHandler(): ProxyHandler<Counter> {
  return {
    get(t, key) {
      return key === "hits" ? t.hits + 1 : undefined;
    },
  };
}
const incremented = new Proxy(target, makeHandler());
console.log(incremented.hits, target.hits);

// The same literal lowered inline, contextually typed by the constructor.
const inline = new Proxy(target, {
  get(t, key) {
    return key === "hits" ? t.hits * 3 : undefined;
  },
  set(t, key, value) {
    t[key] = value;
    return true;
  },
});
inline.hits = 2;
console.log(inline.hits, target.hits);
