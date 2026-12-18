// `value?.toString()` where the value is `Buffer | string | undefined`: the
// optional step leaves a receiver the chain proved non-nullish, and each
// arm answers its text. Node's Buffer.toString() with no encoding decodes
// UTF-8; String.prototype.toString() answers the string.
function show(value: Buffer | string | undefined): string {
  return JSON.stringify(value?.toString().trim());
}
console.log(show("  text  "));
console.log(show(Buffer.from("  bytes  ")));
console.log(show(undefined));
