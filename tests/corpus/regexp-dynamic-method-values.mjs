function bindTest(pattern) {
  return pattern.test.bind(pattern);
}

function read(pattern, name) {
  return pattern[name];
}

const pattern = /a/g;
const matches = bindTest(pattern);
console.log(matches("aba"), pattern.lastIndex);
console.log(matches("aba"), pattern.lastIndex);
console.log(matches("aba"), pattern.lastIndex);

const test = read(pattern, "test");
console.log(test === read(/b/, "test"), test.call(/b/, "b"));
console.log(read(pattern, "exec").call(/b/, "abc")[0]);
console.log(read(pattern, "toString").call(/b/i));
