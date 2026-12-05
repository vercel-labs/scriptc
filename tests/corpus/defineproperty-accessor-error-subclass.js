// An accessor descriptor can replace a JavaScript class field below a
// runtime-provided base. The hierarchy's field tracking stops at the runtime
// class (Error here): the user classes share one property bag, the runtime
// class keeps its own layout.
class AppError extends Error {
  constructor(message, context) {
    super(message);
    this.context = context;
  }
}
class CodeError extends AppError {
  constructor(message, context, code) {
    super(message, context);
    this.code = code;
  }
}
class DirectError extends Error {
  constructor() {
    super("direct");
    this.x = 1;
  }
}
function defineCode(o) {
  return Object.defineProperty(o, "code", { get() { return 7; } });
}
function defineX(o) {
  return Object.defineProperty(o, "x", { get() { return 2; } });
}

const e = new CodeError("boom", "ctx", 1);
console.log(e instanceof Error, e instanceof AppError, e.message, e.context, e.code);
const ret = defineCode(e);
console.log("identity", ret === e, ret.code, ret.context, ret.message);
console.log(String(ret));

const d = new DirectError();
const rd = defineX(d);
console.log("direct", rd === d, rd.x, rd.message, String(rd));
