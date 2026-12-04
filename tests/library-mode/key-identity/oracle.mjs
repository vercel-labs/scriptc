// Node's answer for the fixture's program: the same object added twice is one
// Set key, so parse() answers 1.
function parse(json) {
  const rows = new Set();
  const value = JSON.parse(json);
  rows.add(value);
  rows.add(value);
  return rows.size;
}

console.log(`size: ${parse('{"id":1,"tag":"x"}')}`);
