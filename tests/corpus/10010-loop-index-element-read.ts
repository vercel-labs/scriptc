// A bounded loop index over a fixed-length array the program never mutates
// reads a present element: `load[index]` is a number, so a number method
// compiles statically instead of being refused as a possibly-undefined read.
export {}

let load: number[] = [1.5, 2.25, 3]
for (let index = 0; index < 3; index++) console.log(load[index].toFixed(2))
