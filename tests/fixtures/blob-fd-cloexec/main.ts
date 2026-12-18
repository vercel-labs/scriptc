// fs.openAsBlob keeps the descriptor it opened for the Blob's whole life, so
// the open itself has to carry close-on-exec: a child spawned while the Blob
// lives must not inherit the file. Usage: main <file>
import { openAsBlob } from "node:fs";

const blob = await openAsBlob(process.argv[2]!);
console.log("size", blob.size);
