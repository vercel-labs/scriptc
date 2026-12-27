const text = "😀a1 b22";

for (const m of text.matchAll(/\d+/g)) {
  console.log("parenthesized", m[0], (m).index);
}

for (const m of text.matchAll(/\d+/g)) {
  console.log("non-null", m[0], m!.index);
}

for (const m of text.matchAll(/\d+/g)) {
  const readIndex = () => m.index;
  console.log("captured", m[0], readIndex());
}
