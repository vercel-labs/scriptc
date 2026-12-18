// A destructured pair whose second value is `{}` in one row and
// `{ host: string }` in another. The checker gives the binding an
// all-optional arm (`{ host?: undefined }`), which the IR stores as a
// record whose field holds the absent state; the empty-object row must
// enter that arm and read `undefined`, as Node does. The guard and the
// two-field rows exercise the same conversion.
for (const [label, bag] of [["empty", {}], ["hostonly", { host: "127.0.0.1" }]]) {
  console.log(label, bag.host);
}

for (const [label, bag] of [["empty", {}], ["both", { host: "h", port: 8080 }]]) {
  console.log(label, bag.host === undefined ? "none" : bag.host, bag.port);
}
