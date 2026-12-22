// dns lookup and an IPv6 zone suffix: net.isIP's own tests decide whether a
// hostname is a literal, so a scoped literal such as "::1%lo" answers
// unchanged in the callback form, the promise form and lookupService, while an
// empty or malformed zone leaves the string a name for getaddrinfo. Option
// properties are read with a JavaScript property Get three times each --
// presence, validation, use -- so own getters, inherited members and array
// expando properties apply, a getter's value and its errors stay observable,
// and a stateful getter answers each read on its own.
import * as dns from "node:dns";
import { lookup, lookupService } from "node:dns/promises";

type LookupOptions = {
  family?: number;
  all?: boolean;
  verbatim?: boolean;
  order?: "verbatim" | "ipv4first" | "ipv6first";
};

function describe(value: unknown): string {
  return JSON.stringify(value);
}

function code(error: unknown): string {
  return (error as NodeJS.ErrnoException).code ?? "";
}

// A scoped literal is still a literal: the address comes back unchanged.
for (const host of ["::1%lo", "::1%1", "fe80::1%lo"]) {
  try {
    console.log(host, "ok", describe(await lookup(host)));
  } catch (error) {
    console.log(host, "threw", code(error), (error as Error).message);
  }
}
console.log("scoped family 4", describe(await lookup("::1%lo", { family: 4 })));
console.log("scoped all", describe(await lookup("::1%lo", { all: true })));

// An empty or malformed zone is not part of an address: the name goes to
// getaddrinfo, which rejects it.
for (const host of ["::1%", "::1%bogus_iface_xyz", "::1%lo%x"]) {
  try {
    console.log(host, "ok", describe(await lookup(host)));
  } catch (error) {
    console.log(host, "threw", code(error), (error as Error).message);
  }
}

// The callback form and lookupService share the same literal test.
await new Promise<void>((resolve) => {
  dns.lookup("::1%lo", (err, address, family) => {
    console.log("callback", err, address, family);
    resolve();
  });
});
await new Promise<void>((resolve) => {
  dns.lookup("::1%lo", { all: true }, (err, addresses) => {
    console.log("callback all", err, describe(addresses));
    resolve();
  });
});
for (const address of ["::1%lo", "::1%"]) {
  try {
    const service = await lookupService(address, 80);
    console.log("service", address, typeof service.hostname, typeof service.service);
  } catch (error) {
    console.log("service", address, "threw", code(error), (error as Error).message);
  }
}

async function accept(label: string, options: LookupOptions): Promise<void> {
  try {
    console.log(label, describe(await lookup("127.0.0.1", options)));
  } catch (error) {
    console.log(label, "threw", code(error), (error as Error).message);
  }
}

// A throwing getter throws synchronously, with its own error, when the read
// that reaches it runs; a lookup that returns instead is reported.
function rejectSync(label: string, options: any): void {
  try {
    const settled = lookup("127.0.0.1", options);
    settled.then(
      () => {},
      () => {},
    );
    console.log(label, "returned");
  } catch (error) {
    console.log(label, "threw", (error as Error).name, (error as Error).message);
  }
}

await accept("getter", { get all() { return true; } });
await accept("prototype", Object.create({ all: true }));
const expando: any = [];
expando.all = true;
await accept("expando", expando);

// Each option is read for presence, validation and use.
let familyReads = 0;
await accept("family-reads", { get family() { familyReads += 1; return 0; } });
console.log("family read count", familyReads);

let allReads = 0;
await accept("all-reads", { get all() { allReads += 1; return false; } });
console.log("all read count", allReads);

let verbatimReads = 0;
await accept("verbatim-reads", { get verbatim() { verbatimReads += 1; return true; } });
console.log("verbatim read count", verbatimReads);

let orderReads = 0;
await accept("order-reads", { get order() { orderReads += 1; return "verbatim" as const; } });
console.log("order read count", orderReads);

// The value the use read answers is the one that applies.
let allState = 0;
await accept("all-stateful", { get all() { allState += 1; return allState === 3; } });

// The value the validation read answers is the one validated.
let familyState = 0;
rejectSync("family-second", { get family() { familyState += 1; return familyState === 2 ? 5 : 0; } });
let orderState = 0;
rejectSync("order-second", {
  get order() {
    orderState += 1;
    return orderState === 2 ? "bogus" : "verbatim";
  },
});

// The use read's value goes through `family + 0`: an object converts with the
// default hint, a BigInt is a mixing error, and a string concatenates.
function familyThird(third: () => unknown): any {
  let reads = 0;
  return {
    get family() {
      reads += 1;
      return reads < 3 ? 4 : third();
    },
  };
}
const defaultHint = {
  [Symbol.toPrimitive](hint: string): number {
    if (hint !== "default") throw new Error("family hint " + hint);
    return 6;
  },
};
await accept("family-default-hint", familyThird(() => defaultHint));
rejectSync("family-bigint", familyThird(() => 1n));
await accept("family-string", familyThird(() => "x"));

// A getter that throws keeps its error in whichever read it happened in.
let familyThrows = 0;
rejectSync("family-throws-third", {
  get family() {
    familyThrows += 1;
    if (familyThrows === 3) throw new Error("family read 3");
    return 0;
  },
});
let allThrows = 0;
rejectSync("all-throws-second", {
  get all() {
    allThrows += 1;
    if (allThrows === 2) throw new Error("all read 2");
    return false;
  },
});
let verbatimThrows = 0;
rejectSync("verbatim-throws-third", {
  get verbatim() {
    verbatimThrows += 1;
    if (verbatimThrows === 3) throw new Error("verbatim read 3");
    return true;
  },
});
let orderThrows = 0;
rejectSync("order-throws-first", {
  get order() {
    orderThrows += 1;
    throw new Error("order read " + orderThrows);
  },
});

rejectSync("all", { get all() { return "yes"; } });
rejectSync("family", { get family() { return 5; } });
rejectSync("verbatim", { get verbatim() { return "no"; } });
rejectSync("order", { get order() { return "bogus"; } });
