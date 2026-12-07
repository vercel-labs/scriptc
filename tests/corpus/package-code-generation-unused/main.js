// A package module with an unused new Function compiles natively: the
// module evaluates (defining the closures) and the program never calls the
// generated-code path, so the output matches Node.
import { answer } from "codegen-pkg";

console.log("answer", answer());
