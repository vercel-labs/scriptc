// A 'data' chunk is a Buffer even when the annotation only says Uint8Array:
// string concatenation decodes it as UTF-8, as Node does, while a plain
// Uint8Array joins its elements with commas.
let text = "";
process.stdin.on("data", (chunk: Uint8Array) => {
  text += chunk;
});
process.stdin.on("end", () => {
  const plain = new Uint8Array([65, 66]);
  let joined = "";
  joined += plain;
  console.log(JSON.stringify({ text, joined }));
});
