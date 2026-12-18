// A pfx entry (or the option's whole value) is interpolated as a template
// literal, so a plain object's own toString runs: it answers the text, and
// its throw reaches the caller. A buf or passphrase member interpolates the
// same way.
import * as https from "node:https";

const agent = new https.Agent();

function show(label: string, options: any): void {
  try {
    console.log(label, JSON.stringify(agent.getName(options)));
  } catch (error) {
    console.log(label, "caught", (error as Error).name + ": " + (error as Error).message);
  }
}

show("entry", { host: "h", port: 443, pfx: [{ toString() { return "CUSTOM"; } }] });
show("buf", { host: "h", port: 443, pfx: [{ buf: { toString() { return "BUF"; } } }] });
show("passphrase", {
  host: "h",
  port: 443,
  pfx: [{ passphrase: { toString() { return "PAIR"; } } }],
});
show("single", { host: "h", port: 443, pfx: { toString() { return "ONE"; } } });
show("throw", {
  host: "h",
  port: 443,
  pfx: [{ toString() { throw new Error("entry toString"); } }],
});
