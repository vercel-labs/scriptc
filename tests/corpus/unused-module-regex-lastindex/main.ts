// A match on a regex another module exports resets that regex's lastIndex;
// it is an effect, so the unread module that runs it must still evaluate.
import { lastIndex } from "./shared.ts";
import { used } from "./barrel.ts";

console.log(used(), lastIndex());
