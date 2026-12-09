// Capture-name validation: a duplicate name is the constructor's TypeError
// with Node's exact message, whether the duplicate is adjacent, separated by
// other captures, or at the end of a long pattern. Auto-numbered names of
// unnamed parts must not collide with each other.
function attempt(label: string, pathname: string): void {
  try {
    new URLPattern({ pathname });
    console.log(label, "accepted");
  } catch (error) {
    const e = error as Error;
    console.log(label, "threw", e.constructor.name, e.message);
  }
}

attempt("adjacent", "/:a/:a");
attempt("separated", "/:a/:b/:a");
attempt("mixed", "/x/:id/:y/:id");
attempt("auto-numbers", "/*/*");
attempt("auto-and-named", "/*/:id/*");

// The parser must stay fast with many distinct names; only the last part is
// a duplicate, so the duplicate check is what decides the outcome.
const names: string[] = [];
for (let i = 0; i < 5000; i++) names.push(":p" + i);
names.push(":p0");
attempt("many", "/" + names.join("/"));
