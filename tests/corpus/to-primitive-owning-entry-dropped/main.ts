// The Symbol.toPrimitive getter drops the only entry that owns the object and
// then answers the converter, so the receiver must stay alive for the call.
// Node converts with the receiver's own entry already gone.

const registry: any = {
  item: {
    get [Symbol.toPrimitive]() {
      delete registry.item;
      return (hint: string) => `converted:${hint}`;
    },
  },
};

console.log(`${registry.item}`);
console.log("item" in registry);
