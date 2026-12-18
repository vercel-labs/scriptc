// Two unused modules load each other: dropping both splices their loads
// through the barrel, so evaluation order and the surviving module stay
// exactly as Node runs them.
import { used } from "./barrel.ts";

console.log(used());
