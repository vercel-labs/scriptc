// An Error subclass that adds nothing to Error's instances may return an
// existing Error from its constructor: Node answers the returned object
// itself, with its own identity, class, message, name, stack and cause.
import * as util from "node:util";

class ErrorView extends Error {
  constructor(error: Error) {
    super();
    return error;
  }
}
const original = new Error("original", { cause: "root" });
const view = new ErrorView(original);
console.log(view === original);
console.log(view instanceof ErrorView, view instanceof Error);
console.log(view.name, view.message, view.cause);
console.log(view.stack === original.stack);
console.log(String(view));
// Inspecting it names its own class. (The stack is cleared: compiled
// errors carry none.)
original.stack = "";
console.log(util.inspect(view));

// Returning only on some paths: the other paths answer the new instance.
class Boom extends Error {
  static wrapped = 0;
  static {
    Boom.wrapped = 0;
  }
  constructor(error: Error | string, reuse: boolean) {
    super(typeof error === "string" ? error : error.message);
    if (reuse && typeof error !== "string") return error;
    Boom.wrapped++;
  }
}
const kept = new Error("kept");
const reused = new Boom(kept, true);
const fresh = new Boom(kept, false);
const fromText = new Boom("text", true);
console.log(reused === kept, reused instanceof Boom, reused.message);
console.log(fresh === kept, fresh instanceof Boom, fresh instanceof Error, fresh.message);
console.log(fromText instanceof Boom, fromText.message, fromText.name, Boom.wrapped);

// The returned error keeps its own class: a TypeError stays a TypeError.
const typeError = new TypeError("bad type");
const typeView = new ErrorView(typeError);
console.log((typeView as Error) === typeError, typeView instanceof TypeError, typeView instanceof ErrorView);
console.log(typeView.name, typeView.message, String(typeView));

// A program subclass of Error returned through a view of it.
class CodedError extends Error {
  code: number;
  constructor(message: string, code: number) {
    super(message);
    this.code = code;
  }
  describe(): string {
    return `${this.message}#${this.code}`;
  }
}
class CodedView extends CodedError {
  constructor(error: CodedError) {
    super("unused", 0);
    return error;
  }
}
const coded = new CodedError("coded", 7);
const codedView = new CodedView(coded);
console.log(codedView === coded, codedView instanceof CodedView, codedView instanceof CodedError);
console.log(codedView.code, codedView.describe(), codedView.message);

// Thrown and caught through the view.
try {
  throw new ErrorView(new RangeError("out of range"));
} catch (e) {
  console.log(e instanceof RangeError, e instanceof ErrorView, (e as Error).message);
}

// Views kept in a typed array and read back.
const views: ErrorView[] = [new ErrorView(new Error("a")), new ErrorView(new Error("b"))];
console.log(views.map((v) => v.message).join(","), views.every((v) => v instanceof ErrorView));
