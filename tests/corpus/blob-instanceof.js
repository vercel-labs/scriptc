// A Blob the program made answers instanceof Blob, and a File answers both
// File and Blob, as under Node.
var b = new Blob(["x"]);
console.log(b instanceof Blob, b.size, JSON.stringify(b.type));
var f = new File(["y"], "n.txt", { type: "text/plain" });
console.log(f instanceof File, f instanceof Blob, f.name, f.size);
