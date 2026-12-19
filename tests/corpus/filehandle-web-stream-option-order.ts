// filehandle.readableWebStream(options) reads its options record in Node's
// order: `type` first, then `autoClose`. A throwing `type` getter therefore
// answers in place of an `autoClose` that is itself rejected or throws, and
// `autoClose` is only looked at once `type` has been read. A rejected
// `autoClose` is named a property, as Node renders an option-bag member, and
// the handle's state error still comes before the record is read at all.
import * as fs from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const dir = fs.mkdtempSync(join(tmpdir(), "scr-fh-web-stream-order-"));
const file = join(dir, "data.bin");
fs.writeFileSync(file, Buffer.from("hello world\n"));

const report = (label: string, err: any) => console.log(label, err.name, err.code, err.message);
const read = (gets: string[]) => gets.join(",");

// An accepted record is destructured type first, then autoClose.
{
  const gets: string[] = [];
  const options: any = {
    get type() {
      gets.push("type");
      return "bytes";
    },
    get autoClose() {
      gets.push("autoClose");
      return false;
    },
  };
  const handle = await fs.promises.open(file, "r");
  try {
    const stream = handle.readableWebStream(options);
    await stream.cancel();
    console.log("accepted record", "ok", read(gets));
  } catch (err) {
    report("accepted record", err);
  }
  await handle.close().catch(() => {});
}

// A throwing type getter wins over an autoClose that validation would reject.
{
  const gets: string[] = [];
  const options: any = {
    get type() {
      gets.push("type");
      throw new Error("type getter");
    },
    autoClose: 1,
  };
  const handle = await fs.promises.open(file, "r");
  try {
    handle.readableWebStream(options);
    console.log("type getter with rejected autoClose", "no error", read(gets));
  } catch (err) {
    report("type getter with rejected autoClose", err);
    console.log("type getter with rejected autoClose", "reads", read(gets));
  }
  await handle.close().catch(() => {});
}

// A throwing type getter also wins over a throwing autoClose getter, which is
// never reached.
{
  const gets: string[] = [];
  const options: any = {
    get type() {
      gets.push("type");
      throw new Error("type getter");
    },
    get autoClose() {
      gets.push("autoClose");
      throw new Error("autoClose getter");
    },
  };
  const handle = await fs.promises.open(file, "r");
  try {
    handle.readableWebStream(options);
    console.log("both getters throw", "no error", read(gets));
  } catch (err) {
    report("both getters throw", err);
    console.log("both getters throw", "reads", read(gets));
  }
  await handle.close().catch(() => {});
}

// A throwing autoClose getter answers once type has been read.
{
  const gets: string[] = [];
  const options: any = {
    get type() {
      gets.push("type");
      return undefined;
    },
    get autoClose() {
      gets.push("autoClose");
      throw new Error("autoClose getter");
    },
  };
  const handle = await fs.promises.open(file, "r");
  try {
    handle.readableWebStream(options);
    console.log("autoClose getter throws", "no error", read(gets));
  } catch (err) {
    report("autoClose getter throws", err);
    console.log("autoClose getter throws", "reads", read(gets));
  }
  await handle.close().catch(() => {});
}

// A rejected autoClose comes after the type read and names a property.
{
  const gets: string[] = [];
  const options: any = {
    get type() {
      gets.push("type");
      return "bytes";
    },
    autoClose: 1,
  };
  const handle = await fs.promises.open(file, "r");
  try {
    handle.readableWebStream(options);
    console.log("rejected autoClose", "no error", read(gets));
  } catch (err) {
    report("rejected autoClose", err);
    console.log("rejected autoClose", "reads", read(gets));
  }
  await handle.close().catch(() => {});
}

// A proxy answers the same reads through its get trap.
{
  const gets: string[] = [];
  const options = new Proxy({} as any, {
    get(target, key, receiver) {
      if (typeof key === "string") gets.push(key);
      return Reflect.get(target, key, receiver);
    },
  });
  const handle = await fs.promises.open(file, "r");
  try {
    const stream = handle.readableWebStream(options);
    await stream.cancel();
    console.log("proxy record", "ok", read(gets));
  } catch (err) {
    report("proxy record", err);
  }
  await handle.close().catch(() => {});
}

// A record whose only member is type is accepted, undefined included.
{
  const handle = await fs.promises.open(file, "r");
  try {
    const stream = handle.readableWebStream({ type: "bytes" } as any);
    await stream.cancel();
    console.log("type only", "ok");
  } catch (err) {
    report("type only", err);
  }
  await handle.close().catch(() => {});
}
{
  const handle = await fs.promises.open(file, "r");
  try {
    const stream = handle.readableWebStream({ type: undefined } as any);
    await stream.cancel();
    console.log("type undefined", "ok");
  } catch (err) {
    report("type undefined", err);
  }
  await handle.close().catch(() => {});
}

// A closed handle answers its state error before the record is read.
{
  const gets: string[] = [];
  const options: any = {
    get type() {
      gets.push("type");
      throw new Error("type getter");
    },
  };
  const handle = await fs.promises.open(file, "r");
  await handle.close();
  try {
    handle.readableWebStream(options);
    console.log("closed handle", "no error", read(gets));
  } catch (err) {
    report("closed handle", err);
    console.log("closed handle", "reads", read(gets));
  }
}

fs.rmSync(dir, { recursive: true, force: true });
