// Finding 1279: an input record with an undeclared key keeps its source, and
// an optional field absent from that source is assigned afterwards. The spread
// still appends the assigned field, in Node's own-key order.
interface Scoped {
  scope?: string;
}
const opts = JSON.parse('{"extra":"e"}') as Scoped;
opts.scope = "admin";
console.log(Object.keys(opts).join(","));
console.log(new URLSearchParams({ ...opts }).toString());
