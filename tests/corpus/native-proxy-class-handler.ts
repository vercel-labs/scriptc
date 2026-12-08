// A class instance is a native Proxy handler: the construction passes the
// class's trap methods in a side table, and the traps run with the instance
// as their receiver, so handler state is observable through them.
class Doubling {
  factor = 2;
  get(target: any, key: string): any {
    return target[key] * this.factor;
  }
  set(target: any, key: string, value: any): boolean {
    target[key] = value * 2;
    return true;
  }
}
const data: any = { v: 5 };
const proxied: any = new Proxy(data, new Doubling());
console.log(proxied.v);
proxied.v = 7;
console.log(data.v, proxied.v);

class Empty {}
const forwarded: any = new Proxy({ b: 9 }, new Empty());
console.log(forwarded.b);
