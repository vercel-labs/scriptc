// getName walks a pfx array while each entry's toString runs. A toString that
// deletes the option's only owning property (options.pfx) must not free the
// array the walk is iterating: Node keeps its local reference to it.
import { Agent } from "node:https";

const agent = new Agent();
const options: any = {};
const entry = {
  buf: {
    toString(): string {
      delete options.pfx;
      return "AAAA";
    },
  },
};
options.pfx = [entry, { buf: "BBBB", passphrase: "pp" }];
console.log(agent.getName(options));
