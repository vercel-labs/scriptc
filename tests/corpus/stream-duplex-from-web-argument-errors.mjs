// Duplex.fromWeb's pair validation follows Node's order: both members are
// read before either is validated, a throwing getter keeps its own error,
// null and arrays are not pairs, and options.signal is validated only after
// the writer and the reader are taken. A falsy signal is ignored. A rejected
// signal, or an aborted getter that throws on any of its reads, leaves both
// streams locked, as in Node, and a locked writable wins over an invalid
// signal.
import { Duplex } from "node:stream";

const log = [];

function capture(label, fn) {
  try {
    fn();
    log.push(`${label} ok`);
  } catch (error) {
    log.push(`${label} ${error.constructor.name} ${error.code} ${error.message}`);
  }
}

const source = () => new ReadableStream();
const sink = () => new WritableStream();

capture("pair null", () => Duplex.fromWeb(null));
capture("pair []", () => Duplex.fromWeb([]));
capture("readable getter", () =>
  Duplex.fromWeb({
    get readable() {
      throw new Error("boom-readable");
    },
    writable: sink(),
  }),
);
capture("writable getter", () =>
  Duplex.fromWeb({
    readable: source(),
    get writable() {
      throw new Error("boom-writable");
    },
  }),
);
capture("readable invalid writable getter", () =>
  Duplex.fromWeb({
    readable: 123,
    get writable() {
      throw new Error("boom-writable");
    },
  }),
);
capture("readable getter writable invalid", () =>
  Duplex.fromWeb({
    get readable() {
      throw new Error("boom-readable");
    },
    writable: 456,
  }),
);
{
  const writable = sink();
  capture("bad readable bad signal", () =>
    Duplex.fromWeb({ readable: 123, writable }, { signal: 456 }),
  );
  log.push(`bad readable writable locked ${writable.locked}`);
}
{
  const readable = source();
  const writable = sink();
  capture("unlocked bad signal", () => Duplex.fromWeb({ readable, writable }, { signal: 456 }));
  log.push(
    `unlocked bad signal readable locked ${readable.locked} writable locked ${writable.locked}`,
  );
}
{
  const readable = source();
  const writable = sink();
  let reads = 0;
  const throwingSignal = {
    get aborted() {
      reads += 1;
      throw new Error("boom-aborted");
    },
  };
  capture("unlocked throwing aborted", () =>
    Duplex.fromWeb({ readable, writable }, { signal: throwingSignal }),
  );
  log.push(
    `unlocked throwing aborted reads ${reads} readable locked ${readable.locked} writable locked ${writable.locked}`,
  );
}
{
  const readable = source();
  const writable = sink();
  writable.getWriter();
  let reads = 0;
  const throwingSignal = {
    get aborted() {
      reads += 1;
      throw new Error("boom-aborted");
    },
  };
  capture("locked writable throwing aborted", () =>
    Duplex.fromWeb({ readable, writable }, { signal: throwingSignal }),
  );
  log.push(`locked writable throwing aborted reads ${reads} readable locked ${readable.locked}`);
}
{
  const readable = source();
  const writable = sink();
  writable.getWriter();
  capture("locked writable bad signal", () =>
    Duplex.fromWeb({ readable, writable }, { signal: 456 }),
  );
  log.push(`locked writable bad signal readable locked ${readable.locked}`);
}
{
  const writable = sink();
  const readable = source();
  readable.getReader();
  capture("locked readable", () => Duplex.fromWeb({ readable, writable }));
  log.push(`locked readable writable locked ${writable.locked}`);
}
{
  const readable = source();
  const writable = sink();
  writable.getWriter();
  capture("locked writable", () => Duplex.fromWeb({ readable, writable }));
  log.push(`locked writable readable locked ${readable.locked}`);
}

for (const [label, signal] of [
  ["false", false],
  ["0", 0],
  ["empty string", ""],
  ["null", null],
]) {
  const readable = source();
  const writable = sink();
  capture(`falsy signal ${label}`, () => {
    const duplex = Duplex.fromWeb({ readable, writable }, { signal });
    log.push(`falsy signal ${label} duplex ${duplex instanceof Duplex}`);
  });
  log.push(
    `falsy signal ${label} readable locked ${readable.locked} writable locked ${writable.locked}`,
  );
}
{
  const readable = source();
  const writable = sink();
  let reads = 0;
  const statefulSignal = {
    get aborted() {
      reads += 1;
      if (reads === 1) return false;
      throw new Error("second aborted");
    },
  };
  capture("stateful aborted", () =>
    Duplex.fromWeb({ readable, writable }, { signal: statefulSignal }),
  );
  log.push(
    `stateful aborted reads ${reads} readable locked ${readable.locked} writable locked ${writable.locked}`,
  );
}

for (const line of log) console.log(line);
