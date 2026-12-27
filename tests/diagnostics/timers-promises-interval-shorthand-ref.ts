// timers/promises setInterval(delay, value, options): the options object takes
// `ref: boolean` and `signal`, and the shorthand `{ ref }` is refused. The
// interval lowering evaluates the options as (ref, signal), so it cannot keep
// the order the source writes them in the way setTimeout's options path does.
import { setInterval } from "node:timers/promises";

async function main(): Promise<void> {
  const ref = false;
  for await (const value of setInterval(1, "tick", { ref })) {
    console.log(value);
    break;
  }
}

void main();
