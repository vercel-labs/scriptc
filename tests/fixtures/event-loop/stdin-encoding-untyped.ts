// process.stdin.setEncoding("utf8") with an unannotated 'data' chunk:
// Node passes the decoded strings, while the declarations (net.Socket's
// 'data' overload) say Buffer. The listener must observe the strings.
let data = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  data += chunk;
});
process.stdin.on("end", () => {
  console.log("got:" + data.trim());
});
