"use strict";
// The receiver's getOwnPropertyDescriptor trap answers a typed record (the
// descriptor literal is compiled as a typed shape, not a plain dynamic
// object). OrdinarySet still reads its accessor descriptor and refuses the
// data write; strict mode throws Node's TypeError.
const target: Record<string, number> = { x: 1 };
const seen: number[] = [];
const handler: any = {
  getOwnPropertyDescriptor(t: any, key: string | symbol): any {
    if (key === "x")
      return {
        get: (): number => 1,
        set: (value: number): void => {
          seen.push(value);
        },
        enumerable: true,
        configurable: true,
      };
    return Reflect.getOwnPropertyDescriptor(t, key);
  },
};
const proxy = new Proxy(target, handler);
try {
  proxy.x = 5;
  console.log("typed", "wrote", target.x, seen.join(","));
} catch (error) {
  console.log(
    "typed",
    (error as Error).name,
    JSON.stringify((error as Error).message),
    target.x,
    seen.join(","),
  );
}
