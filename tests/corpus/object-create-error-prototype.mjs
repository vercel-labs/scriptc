// Object.create over a built-in error's prototype copies the properties and
// keeps the prototype chain: both instanceof answers survive, exactly Node's
// OrdinaryHasInstance walk (which does not consult the error identity cache).
const original = new TypeError('test', { cause: 'kernel' })
const clone = Object.create(Object.getPrototypeOf(original), Object.getOwnPropertyDescriptors(original))
console.log(original instanceof Error, original instanceof TypeError)
console.log(clone instanceof Error, clone instanceof TypeError, clone.message, clone.cause)
console.log(clone instanceof RangeError, clone instanceof EvalError)
console.log(Object.getPrototypeOf(clone) === Object.getPrototypeOf(original))
console.log(Object.getPrototypeOf(clone) instanceof Error)

const range = new RangeError('range')
const rangeClone = Object.create(Object.getPrototypeOf(range), Object.getOwnPropertyDescriptors(range))
console.log(rangeClone instanceof RangeError, rangeClone instanceof TypeError, rangeClone instanceof Error)
