// A union of two string-like arms keeps the string method table.
for (const pick of ["s", "n"]) {
  const text = pick === "n" ? "a" + "b" : "c d";
  console.log(text.split(" ").join("+"));
}
