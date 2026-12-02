// A member BOTH arms declare (`toString` on string | number) cannot be a
// dynamic member read; each arm's own static lowering runs under its tag.
function mix(pick) { return pick === "n" ? 12 : "ab"; }
for (const pick of ["s", "n"]) {
  const value = mix(pick);
  console.log(typeof value.toString(), value.toString());
}
