// The same shape in a JavaScript file: the runtime's stream object boxes
// whichever chunk kind Node delivers, and the unannotated parameter holds
// it (a Buffer before setEncoding, the decoded string after).
let data = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  data += chunk;
});
process.stdin.on("end", () => {
  console.log("got:" + data.trim());
});
