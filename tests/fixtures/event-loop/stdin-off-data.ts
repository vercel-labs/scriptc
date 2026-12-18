// off() removes a registered listener before input arrives; the remaining
// 'data' listener receives everything and 'end' still fires. Chunk
// boundaries do not decide the output.
process.stdin.setEncoding("utf8");
let removed = "";
let all = "";
const onData = (chunk: string): void => {
  removed += chunk;
};
process.stdin.on("data", onData);
process.stdin.off("data", onData);
process.stdin.on("data", (chunk: string): void => {
  all += chunk;
});
process.stdin.on("end", () => {
  console.log(JSON.stringify({ removed, all }));
});
