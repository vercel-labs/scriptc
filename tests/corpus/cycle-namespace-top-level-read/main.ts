// A namespace-import member read runs at a cycle member's top level. The
// imported module finished evaluating before the importer's body, so Node
// answers the exporter's live binding: a const, a class, a hoisted function,
// a default function, a `var`, and a re-exported name all read their final
// values.
import { total, tag, made, nine, counted, renamed } from "./command.ts";

console.log(total, tag, made, nine, counted, renamed);
