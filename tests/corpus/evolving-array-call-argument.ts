// An evolving `any[]` (the unannotated `const xs = []` shape) passed into a
// typed array parameter stays dynamically typed at the source: JavaScript
// keeps one array, so a later push of another element type must keep
// working. The call-boundary exception covers the value-selecting forms a
// call argument can take — a conditional's selected operand, a logical
// operand and a comma expression's last operand — not just the bare name.
function total(values: number[]): number {
  let sum = 0;
  for (const v of values) sum += v;
  return sum;
}

const conditional: any[] = [];
conditional.push(1);
console.log(total(process.argv.length >= 0 ? conditional : []));
conditional.push('z');
console.log(conditional.length, total([1]), conditional.join(','));

const logical: any[] = [];
logical.push(2);
console.log(total(logical ?? []));
logical.push('y');
console.log(logical.length, logical.join(','));

const comma: any[] = [];
comma.push(3);
let calls = 0;
console.log(total((calls++, comma)));
comma.push('x');
console.log(comma.length, calls, comma.join(','));

const plain: any[] = [];
plain.push(4);
console.log(total(plain));
plain.push('w');
console.log(plain.length, plain.join(','));
