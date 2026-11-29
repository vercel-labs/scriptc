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

void moduleAlias();
void globalDigest();
void castWrapper();
