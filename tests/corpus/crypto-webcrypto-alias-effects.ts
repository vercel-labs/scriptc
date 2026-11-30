// WebCrypto aliases: a binding of the module keeps the native fast path,
// and an application object with its own subtle member keeps its method.
import * as crypto from "node:crypto";

async function moduleAlias(): Promise<void> {
  const m = crypto;
  const s = m.webcrypto.subtle;
  const d = await s.digest("SHA-256", new Uint8Array([4]));
  console.log("module alias digest", d.byteLength);
}

async function globalDigest(): Promise<void> {
  const g = crypto.webcrypto.subtle;
  const d = await g.digest("SHA-256", new Uint8Array([2]));
  console.log("global digest", d.byteLength);
}

const appWrapper = {
  subtle: {
    sign(): string {
      return "user-sign";
    },
  },
};
function appWrapperOf() {
  return appWrapper;
}
function wrapperCase(): void {
  console.log("wrapper", appWrapperOf().subtle.sign());
}
wrapperCase();

function wrap(): { subtle: SubtleCrypto } {
  return {
    subtle: {
      digest() {
        throw new Error("denied-cast");
      },
    } as unknown as SubtleCrypto,
  };
}

async function castWrapper(): Promise<void> {
  try {
    await wrap().subtle.digest("SHA-256", new Uint8Array([7]));
    console.log("cast no throw");
  } catch (e) {
    console.log("cast threw", (e as Error).message);
  }
}


// A reassigned binding is not the module: its replacement object's own
// methods run, and a factory's subtle and webcrypto members kept in const
// aliases are application objects, not the native surface.
let swapped: any = crypto;
swapped = {
  webcrypto: {
    subtle: {
      digest() {
        throw new Error("reassigned-swap");
      },
    },
  },
};

function appSurface(): { subtle: SubtleCrypto; webcrypto: Crypto } {
  return {
    subtle: {
      digest() {
        throw new Error("alias-subtle");
      },
    } as unknown as SubtleCrypto,
    webcrypto: {
      subtle: {
        digest() {
          throw new Error("alias-webcrypto");
        },
      },
    } as unknown as Crypto,
  };
}

async function provenanceCases(): Promise<void> {
  try {
    await swapped.webcrypto.subtle.digest("SHA-256", new Uint8Array([9]));
    console.log("reassigned no throw");
  } catch (e) {
    console.log("reassigned threw", (e as Error).message);
  }
  const app = appSurface();
  const s = app.subtle;
  try {
    await s.digest("SHA-256", new Uint8Array([10]));
    console.log("alias subtle no throw");
  } catch (e) {
    console.log("alias subtle threw", (e as Error).message);
  }
  const w = app.webcrypto;
  try {
    await w.subtle.digest("SHA-256", new Uint8Array([11]));
    console.log("alias webcrypto no throw");
  } catch (e) {
    console.log("alias webcrypto threw", (e as Error).message);
  }
}


async function main(): Promise<void> {
  await moduleAlias();
  await globalDigest();
  await castWrapper();
  await provenanceCases();
}

void main();
