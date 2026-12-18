// The number arm of the same union occurs at run time: JavaScript reads the
// member off the value, and a number has no `split`, so Node throws its own
// TypeError. The compiled call dispatches on the arm and matches its message.
function make(pick) { return pick === "n" ? 3 : "AG AS"; }
for (const pick of ["s", "n"]) {
  const value = make(pick);
  try { console.log("out", value.split(" ").join("+")); }
  catch (e) { console.log("err", e instanceof TypeError, e.message); }
}
