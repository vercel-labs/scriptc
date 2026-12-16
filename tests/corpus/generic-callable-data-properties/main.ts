// A generic call signature merged with a data property (es-toolkit's
// partial.placeholder shape in TypeScript): TypeScript erases the type
// parameter, so the value is one function whose data property lives on the
// function object; the module-init write and the read compile natively.
interface PartialFn {
  <F extends (...args: any[]) => any>(func: F, ...partialArgs: any[]): F;
  placeholder: symbol;
}

const partial = ((func: (...args: any[]) => any) => func) as PartialFn;
const placeholderSymbol = Symbol("partial.placeholder");
partial.placeholder = placeholderSymbol;
console.log(typeof partial.placeholder, partial.placeholder === placeholderSymbol);

console.log(typeof partial);
