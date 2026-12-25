const key = Symbol("assigned");
class Settings {}
Object.assign(Settings, { [key]: 5, mode: "fast" });
console.log(Settings[key], Settings.mode);
console.log(Reflect.get(Settings, key), key in Settings);
const symbols = Object.getOwnPropertySymbols(Settings);
console.log(symbols.length, symbols[0] === key);
