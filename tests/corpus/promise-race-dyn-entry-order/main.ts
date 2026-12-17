// Every entry expression is evaluated before any dynamic entry's then is
// read: Node evaluates the array left to right, then resolves the entries in
// that order. The getter records only its first read, since the resolver may
// check it again.
const order: string[] = [];

function makeDyn(): any {
  let seen = false;
  return {
    get then() {
      if (!seen) {
        seen = true;
        order.push("then");
      }
      return undefined;
    },
  };
}

async function main(): Promise<void> {
  const raced: Promise<unknown> = Promise.race([
    makeDyn(),
    (order.push("second"), Promise.resolve(1)),
  ]);
  await raced;
  console.log(order.join(","));
}

main();
