// A typed header array with a hole is rejected by the request options store:
// every rejected request must release the ordinary view it materialized, so
// a loop of rejections stays flat under LeakSanitizer.
import * as http from "node:http";

const makeOptions = (): http.RequestOptions => {
  const sparse: string[] = ["ok"];
  sparse[3] = "late";
  const headers: http.OutgoingHttpHeaders = { "x-sparse": sparse };
  return { host: "127.0.0.1", port: 1, headers };
};

let rejected = 0;
let lastCode = "";
for (let i = 0; i < 200; i++) {
  try {
    const req = http.request(makeOptions());
    req.on("error", () => {});
  } catch (error) {
    rejected++;
    lastCode = (error as NodeJS.ErrnoException).code ?? "";
  }
}
console.log("rejected", rejected, lastCode);
