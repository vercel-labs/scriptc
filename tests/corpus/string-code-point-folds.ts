function unitCodes(s: string): string {
  const codes: string[] = [];
  for (let k = 0; k < s.length; k++) codes.push(s.charCodeAt(k).toString(16));
  return `${s.length}:${codes.join(".")}`;
}

const samples = [
  "",
  "a",
  "hello",
  "café résumé",
  "日本語",
  "a😀b🚀c",
  "\uDC00\uD800",
  "x\uDC00\uD800y\uD800\uDC00z",
];

for (const s of samples) {
  const spread = [...s].reverse().join("");
  const fromArray = Array.from(s).reverse().join("");
  console.log("count " + unitCodes(s) + " " + [...s].length + " " + Array.from(s).length);
  console.log(
    "reverse " + unitCodes(spread) + " " + unitCodes(fromArray) + " " + (spread === fromArray),
  );
}

const word = "a😀b";
console.log("split " + [...word].reverse().join(","));
console.log("mapped " + Array.from(word, (c: string) => c + "!").length);
console.log("optional " + Array.from(word)?.length + " " + [...word].length);

let calls = 0;
function nextStr(): string {
  calls++;
  return "a😀b";
}
console.log("once " + [...nextStr()].length + " " + calls);
console.log("once " + Array.from(nextStr()).length + " " + calls);
console.log("once " + unitCodes([...nextStr()].reverse().join("")) + " " + calls);
console.log("once " + unitCodes(Array.from(nextStr()).reverse().join("")) + " " + calls);
