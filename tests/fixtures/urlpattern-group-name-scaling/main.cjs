// Capture group names are validated while a component's pattern is parsed,
// before the regex engine rejects the pattern for its capture count, so a
// component with thousands of groups passes through that check. Each attempt
// below prints its label and outcome, and the harness compares them; the
// check's own cost is measured by the runtime's white-box name-set test,
// which counts the work rather than timing a run.
function named(count) {
  let text = "";
  for (let i = 0; i < count; i++) text += "/:g" + i;
  return text;
}
function auto(count) {
  let text = "";
  for (let i = 0; i < count; i++) text += "/*";
  return text;
}
function attempt(label, pattern) {
  let outcome = "constructed";
  try {
    new URLPattern({ pathname: pattern });
  } catch (error) {
    outcome = "threw " + error.name;
  }
  console.log(label, outcome);
}

attempt("named-5000", named(5000));
attempt("named-40000", named(40000));
attempt("auto-40000", auto(40000));
attempt("named-100000", named(100000));
attempt("duplicate-40000", named(40000) + "/:g0");
attempt("duplicate-200", named(200) + "/:g7");

// The names of an accepted pattern are the ones it matches by.
const accepted = new URLPattern({ pathname: named(200) });
let url = "https://h";
for (let i = 0; i < 200; i++) url += "/v" + i;
console.log("accepted-200", accepted.test(url), accepted.test("https://h/v0"));
