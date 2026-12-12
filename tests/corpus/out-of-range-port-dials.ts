// A numeric port outside 0..65535 fails the dial's validation before a
// socket exists: http.get and tls.connect receive the port as a number, so
// the throw is the dial's own, and the process keeps running.
import * as http from "node:http";
import * as tls from "node:tls";

const attempt = (label: string, dial: () => unknown): void => {
  try {
    dial();
    console.log(label, "no throw");
  } catch (error) {
    console.log(label, (error as NodeJS.ErrnoException).code);
  }
};

attempt("http", () => http.get({ host: "127.0.0.1", port: 70000 }));
attempt("tls", () => tls.connect(70000, "127.0.0.1"));
setTimeout(() => console.log("survived"), 5);
