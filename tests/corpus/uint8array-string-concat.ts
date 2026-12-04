// String conversion of bytes follows JS and Node: a plain Uint8Array joins
// its elements with commas (Array.prototype.toString), while a Buffer
// decodes its bytes as UTF-8 (Buffer.prototype.toString). The same rules
// hold for +=, template literals, String(x), "" + x and Array#join.
const plain = new Uint8Array([104, 105]);
let plus = "";
plus += plain;
const template = `${plain}`;
const string = String(plain);
const prefixed = "" + plain;
console.log(JSON.stringify({ plus, template, string, prefixed }));

const buffer = Buffer.from("hi");
let bufferPlus = "";
bufferPlus += buffer;
const bufferTemplate = `${buffer}`;
const bufferString = String(buffer);
console.log(JSON.stringify({ bufferPlus, bufferTemplate, bufferString }));
