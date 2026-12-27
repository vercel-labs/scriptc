const value = JSON.parse('"boxed"');
const boxed = Object(value);
console.log(`type: ${typeof boxed}`);
