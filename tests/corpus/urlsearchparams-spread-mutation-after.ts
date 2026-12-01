interface P {
  a: string;
  b: string;
}
const p = JSON.parse('{"b":"2","a":"1"}') as P;
const sp = new URLSearchParams({ ...p });
p.a = "9";
p.b = "8";
console.log("u3", sp.toString());
