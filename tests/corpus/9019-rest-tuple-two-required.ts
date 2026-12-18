// Two required elements before the rest: the rest starts at index 2. The
// tuple type is held as a checked-dynamic value, and the rest read stays
// undefined-capable rather than validating into the element type.
function check(): void {
  const g: [string, number, ...string[]] = ["a", 1];
  let c;
  c = g[2];
  console.log("rest2", c === undefined, c);
  console.log("present", g[1], g[0]);
}
check();
