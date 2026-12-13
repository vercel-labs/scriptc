// tsc types a numeric, bitwise, unary or update operation over an `any`
// operand as a Number, but BigInt operands answer a BigInt. An unannotated
// JavaScript binding initialized with such an operation, and a JavaScript
// function returning one, keep the value the operation answered, as Node
// does, instead of converting it to the checker's Number.

// Bindings initialized with the operation.
function sub(a, b) { const r = a - b; return r; }
function band(a, b) { const r = a & b; return r; }
function bxor(a, b) { let r = a ^ b; return r; }
function shr(a, b) { const r = a >> b; return r; }
function neg(a) { const r = -a; return r; }
function inv(a) { const r = ~a; return r; }
function postInc(a) { const r = a++; return [r, a]; }
function preDec(a) { const r = --a; return [r, a]; }
function fieldInc(o) { const r = o.v++; return [r, o.v]; }
function compoundInit(a, b) { let x = a; const r = (x -= b); return [r, x]; }

// Functions returning the operation directly.
function negRet(a) { return -a; }
function invRet(a) { return ~a; }
function andRet(a, b) { return a & b; }
function orRet(a, b) { return a | b; }
function shlRet(a, b) { return (a << b); }
function parenRet(a, b) { return ((a - b)); }
function powRet(a, b) { return a ** b; }
function preIncRet(a) { return ++a; }
function postDecRet(a) { return a--; }
function compoundRet(a, b) { return (a *= b); }
function compoundBitsRet(a, b) { return (a <<= b); }
function fieldRet(o) { return o.v--; }
const arrowNeg = (a) => -a;
const arrowXor = (a, b) => (a ^ b);
const arrowBlock = (a, b) => { const d = a % b; return d; };

// Returns that reach the operation through further unannotated locals,
// declared one per statement or together in one list.
function aliasChain(a, b) { const r = a - b; const s = r; let t = (s); return t; }
function aliasList(a, b) { var r = a & b, s = r, t = s; if (a === b) return s; return t; }

// Callers binding a dynamic result.
function caller(a, b) {
  const n = negRet(a);
  const m = andRet(a, b);
  return [n, m, typeof n, typeof m];
}

// The same functions over a BigInt pair, a Number pair, and numeric strings.
const pairs = [[7n, 2n], [7, 2], ["7", "2"]];
for (const [x, y] of pairs) {
  console.log(sub(x, y), band(x, y), bxor(x, y), shr(x, y), neg(x), inv(x));
  console.log(postInc(x), preDec(x), fieldInc({ v: x }), compoundInit(x, y));
  console.log(negRet(x), invRet(x), andRet(x, y), orRet(x, y), shlRet(x, y), parenRet(x, y));
  console.log(powRet(x, y), preIncRet(x), postDecRet(x), compoundRet(x, y), compoundBitsRet(x, y));
  console.log(fieldRet({ v: x }), arrowNeg(x), arrowXor(x, y), arrowBlock(x, y));
  console.log(caller(x, y));
  console.log(aliasChain(x, y), aliasList(x, y), typeof aliasChain(x, y), typeof aliasList(x, y));
  console.log(typeof sub(x, y), typeof neg(x), typeof invRet(x), typeof preIncRet(x));
}

// A mixed BigInt and Number pair still throws Node's TypeError.
try { console.log(sub(7n, 2)); } catch (e) { console.log(e.name, e.message); }
try { console.log(andRet(7, 2n)); } catch (e) { console.log(e.name, e.message); }
try { console.log(compoundRet(3n, 2)); } catch (e) { console.log(e.name, e.message); }
