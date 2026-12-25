function reactions(seen: string[], count: number): Promise<void> {
  let chain: Promise<void> = Promise.resolve();
  for (let step = 1; step <= count; step++) {
    chain = chain.then(() => {
      seen.push(`t${step}`);
    });
  }
  return chain;
}

async function oneChar(): Promise<void> {
  const seen: string[] = [];
  const loop = (async (): Promise<void> => {
    for await (const char of "a") seen.push(`c${char}`);
    seen.push("end");
  })();
  const chain = reactions(seen, 7);
  await loop;
  await chain;
  console.log(seen.join(","));
}

async function twoChars(): Promise<void> {
  const seen: string[] = [];
  const loop = (async (): Promise<void> => {
    for await (const char of "ab") seen.push(`c${char}`);
    seen.push("end");
  })();
  const chain = reactions(seen, 7);
  await loop;
  await chain;
  console.log(seen.join(","));
}

async function emptyString(): Promise<void> {
  const seen: string[] = [];
  const loop = (async (): Promise<void> => {
    for await (const char of "") seen.push(`c${char}`);
    seen.push("end");
  })();
  const chain = reactions(seen, 5);
  await loop;
  await chain;
  console.log(seen.join(","));
}

async function broken(): Promise<void> {
  const seen: string[] = [];
  const loop = (async (): Promise<void> => {
    for await (const char of "ab") {
      seen.push(`c${char}`);
      break;
    }
    seen.push("end");
  })();
  const chain = reactions(seen, 7);
  await loop;
  await chain;
  console.log(seen.join(","));
}

async function preDeclaredTarget(): Promise<void> {
  const seen: string[] = [];
  let target = "seed";
  const loop = (async (): Promise<void> => {
    for await (target of "ab") seen.push(`c${target}`);
    seen.push("end", target);
  })();
  const chain = reactions(seen, 7);
  await loop;
  await chain;
  console.log(seen.join(","));
}

async function patternedHead(): Promise<void> {
  const seen: string[] = [];
  const loop = (async (): Promise<void> => {
    for await (const [first] of "ab") seen.push(`c${first}`);
    seen.push("end");
  })();
  const chain = reactions(seen, 7);
  await loop;
  await chain;
  console.log(seen.join(","));
}

async function collections(): Promise<void> {
  const set: string[] = [];
  const setLoop = (async (): Promise<void> => {
    for await (const value of new Set([1, 2])) set.push(`v${value}`);
    set.push("end");
  })();
  const map: string[] = [];
  const mapLoop = (async (): Promise<void> => {
    for await (const [key, value] of new Map([["a", 1]])) map.push(`${key}${value}`);
    map.push("end");
  })();
  const setChain = reactions(set, 6);
  const mapChain = reactions(map, 5);
  await setLoop;
  await mapLoop;
  await setChain;
  await mapChain;
  console.log(set.join(","), "|", map.join(","));
}

async function main(): Promise<void> {
  await oneChar();
  await twoChars();
  await emptyString();
  await broken();
  await preDeclaredTarget();
  await patternedHead();
  await collections();
}

void main();
