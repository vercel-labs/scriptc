// A pfx entry's buf runs the program's toString while getName builds the
// key. That callback deletes options.passphrase, which the key has already
// read and still serializes for the entry: the value must stay alive
// across the callback (Node keeps the reference it read).
import * as https from "node:https";

const agent = new https.Agent();
const options: any = {
  host: "example.test",
  port: 443,
  passphrase: "secret",
  pfx: [
    {
      buf: {
        toString() {
          delete options.passphrase;
          return "BUF";
        },
      },
    },
  ],
};
const name = agent.getName(options);
console.log(
  "pfx",
  options.passphrase === undefined,
  name.startsWith("example.test:443:"),
  name.includes("BUF"),
  name.includes("secret"),
);
