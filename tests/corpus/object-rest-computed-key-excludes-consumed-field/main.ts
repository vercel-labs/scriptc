// A computed key beside a rest binding is consumed: the rest copy excludes
// the field the key named, even though the kept source still holds it.
const KEY = "secret";
interface Source {
  visible: string;
  secret: string;
}
const source: Source = { visible: "v", secret: "s" };
const { [KEY]: taken, ...rest } = source;
console.log(taken, JSON.stringify(rest), Object.keys(rest).join(","));
const { secret, ...literalRest } = source;
console.log(secret, JSON.stringify(literalRest), Object.keys(literalRest).join(","));
