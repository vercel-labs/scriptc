// fd 0 closed (exec ./program <&-): Node's stdin is already at its end,
// so no chunk arrives, 'end' fires, and the process exits 0. The stream
// must not spin on the invalid descriptor.
let bytes = 0;
process.stdin.on("data", (chunk) => {
  bytes += chunk.length;
});
process.stdin.on("end", () => {
  console.log("done:" + bytes);
});
process.stdin.on("error", (err) => {
  console.log("err:" + (err as NodeJS.ErrnoException).code);
});
