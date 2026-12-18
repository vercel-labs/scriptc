// A getter that deletes its own property while a checked conversion reads
// it frees the key bytes the conversion still holds: the conversion copies
// the key before running the getter, so the read stays valid.
import { make } from "./hidden.mjs";
const rec: Record<string, string> = make();
console.log(JSON.stringify(rec));
