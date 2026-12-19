// A view whose constructor returns an existing instance of its program
// ancestor answers that object: inspecting the view, or formatting it with
// %j, names the returned object's own class and lists its own fields,
// whether it is an instance of the ancestor or of another of its
// descendants.
import * as util from "node:util";

class CodedError extends Error {
  code: number;
  constructor(message: string, code: number) {
    super(message);
    this.code = code;
  }
}
class CodedView extends CodedError {
  constructor(error: CodedError) {
    super("unused", 0);
    return error;
  }
}
class RetryableError extends CodedError {
  attempts = 3;
}
class HintedError extends CodedError {
  hint: string;
  constructor(message: string, hint: string) {
    super(message, 4);
    this.hint = hint;
  }
}

// Compiled errors carry no stack: clear it so both sides print the header.
function cleared<T extends Error>(error: T): T {
  error.stack = "";
  return error;
}

const coded = new CodedView(cleared(new CodedError("coded", 7)));
const retry = new CodedView(cleared(new RetryableError("retry", 9)));
const hinted = new CodedView(cleared(new HintedError("hinted", "try again")));
console.log(coded instanceof CodedView, retry instanceof RetryableError, hinted instanceof HintedError);
console.log(util.inspect(coded));
console.log(util.inspect(retry));
console.log(util.inspect(hinted));
console.log(util.inspect([coded, retry, hinted]));
console.log(util.inspect({ nested: { deeper: retry } }, { depth: 0 }));
console.log(util.format("%j %j %j", coded, retry, hinted));

// A fresh view (no return taken) still renders as its own class.
class MaybeView extends CodedError {
  constructor(error: CodedError | null) {
    super("fresh", 1);
    if (error !== null) return error;
  }
}
const fresh = cleared(new MaybeView(null));
const reused = new MaybeView(cleared(new RetryableError("reused", 2)));
console.log(util.inspect(fresh), util.inspect(reused));
console.log(util.format("%j %j", fresh, reused));
