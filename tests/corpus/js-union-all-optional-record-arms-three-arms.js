// Three arms: the all-optional one, one with a single field present, and
// one with two. Every read walks the same union.
for (const [label, bag] of [["empty", {}], ["port", { port: 1 }], ["host", { host: "h" }]]) {
  console.log(label, bag.host, bag.port);
}

for (const [label, bag] of [["empty", {}], ["hostonly", { host: "h" }], ["both", { host: "h2", port: 2 }]]) {
  console.log(label, bag.host, bag.port);
}
