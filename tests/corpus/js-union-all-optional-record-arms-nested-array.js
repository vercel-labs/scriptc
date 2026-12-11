// The same all-optional arm reached through a nested pattern and through
// an array element bound before its pair is destructured.
for (const [[label, bag]] of [[["empty", {}]], [["hostonly", { host: "127.0.0.1" }]]]) {
  console.log(label, bag.host);
}

const groups = [[["empty", {}], ["hostonly", { host: "127.0.0.1" }]]];
for (const pairs of groups) {
  for (const [label, bag] of pairs) {
    console.log(label, bag.host);
  }
}

const pairs = [["empty", {}], ["hostonly", { host: "127.0.0.1" }]];
const [firstLabel, firstBag] = pairs[1];
console.log(firstLabel, firstBag.host);
