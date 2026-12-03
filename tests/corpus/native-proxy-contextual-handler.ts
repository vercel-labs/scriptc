// Proxy handler methods are contextually typed by ProxyHandler<T>, but the
// native trap boundary is dynamic: the inline object literal stays an
// untyped handler object and target mutations reach the original record.
const counts = { hits: 1 };
const proxied = new Proxy(counts, {
  get(target, key) {
    return key === "hits" ? target.hits * 2 : 0;
  },
  set(target, key, value) {
    if (key === "hits") target.hits = value;
    return true;
  },
});
console.log(proxied.hits);
proxied.hits = 4;
console.log(counts.hits, proxied.hits);
