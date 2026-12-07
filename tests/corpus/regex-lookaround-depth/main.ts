// Deeply nested lookarounds: the native matcher runs each body on an
// explicit stack, so a 5000-deep nest matches instead of overflowing the C
// stack. Node matches it too.
const depth = 5000
let pattern = "a"
for (let i = 0; i < depth; i++) pattern = `(?=${pattern})`
const re = new RegExp(pattern)
console.log("lookahead", re.test("a"), re.test("b"))

let withTail = "a$"
for (let i = 0; i < depth; i++) withTail = `(?=${withTail})`
console.log("tail", new RegExp(withTail).test("a"), new RegExp(withTail).test("ba"))
