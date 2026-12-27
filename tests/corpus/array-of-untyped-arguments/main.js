const make = (first, second) => Array.of(first, second)
console.log(JSON.stringify(make('a', 42)))
const items = ['a', 42]
console.log(JSON.stringify(Array.of(...items)))
