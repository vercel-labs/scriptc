const key = Symbol("spread");
class Config {
  static [key] = "value";
  static mode = "prod";
}
const snapshot = { ...Config };
console.log(snapshot[key], snapshot.mode);
Config[key] = "changed";
console.log(snapshot[key], Config[key]);
console.log(Object.getOwnPropertySymbols(snapshot).length, Object.keys(snapshot).join(","));
