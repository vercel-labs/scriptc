// Capture group names: a repeated name in one component is a TypeError, a
// name is case-sensitive, and each component validates its own names. The
// parser also rejects a name that does not start with an identifier start.
function show(label, run) {
  try {
    console.log(label, "ok", JSON.stringify(run()));
  } catch (error) {
    console.log(label, "threw", error.name, error.message);
  }
}

const pathnames = [
  "/:a",
  "/:a/:a",
  "/:a(\\d+)/:a",
  "/:a/x/:a",
  "/:a?/:a",
  "{/:a}{/:a}",
  "/:a/:A",
  "/:a/:a1",
  "/:1",
  "/*/*",
];
for (const pathname of pathnames) {
  show(pathname, () => {
    const pattern = new URLPattern({ pathname });
    return [pattern.test("https://h/x/y"), pattern.test("https://h/x")];
  });
}

// A component's duplicate check does not see another component's names.
show("cross-component", () => {
  const pattern = new URLPattern({ pathname: "/:a", hash: ":a", search: ":a" });
  return [pattern.test("https://h/x?a#a"), pattern.test("https://h/x")];
});

// Two hundred distinct names are accepted, and each keeps its own part.
show("many-distinct", () => {
  let text = "";
  let url = "https://h";
  for (let i = 0; i < 200; i++) {
    text += "/:g" + i;
    url += "/v" + i;
  }
  const pattern = new URLPattern({ pathname: text });
  return [pattern.test(url), pattern.test("https://h/v0"), pattern.test("https://h")];
});

// A duplicate after two hundred distinct names is still found.
show("late-duplicate", () => {
  let text = "";
  for (let i = 0; i < 200; i++) text += "/:g" + i;
  return new URLPattern({ pathname: text + "/:g7" }).test("https://h/x");
});
