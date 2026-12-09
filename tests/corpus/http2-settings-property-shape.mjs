// node:http2 settings normalization. Validation reads every known member
// through a property Get (a non-enumerable or inherited member included, so
// an invalid value throws and an accessor runs), reading a defined flag twice
// the way Node's boolean check does. The record is then spread once in its
// own key order: every own enumerable member is read, unknown getters
// included, so one that throws propagates and one that answers differently
// on its second read does not affect validation. Only the recognized
// settings reach the frame, serialized in SETTINGS id order, and a number is
// converted with ToUint32. The handshake paths spread the record before
// validating it, so a non-enumerable member is neither validated nor
// advertised there.
import http2 from "node:http2";

const hex = (record) => http2.getPackedSettings(record).toString("hex");
const hidden = (record, key, value) =>
  Object.defineProperty(record, key, { value, enumerable: false, writable: true, configurable: true });

// Own non-enumerable data property: validated, not packed.
const hiddenData = {};
hidden(hiddenData, "maxConcurrentStreams", 3);
console.log("own non-enumerable data:", hex(hiddenData).length, hex(hiddenData));

// Own non-enumerable accessor: validation reads it once, the frame drops it.
let hiddenGets = 0;
const hiddenAccessor = {};
Object.defineProperty(hiddenAccessor, "maxConcurrentStreams", {
  get() {
    hiddenGets += 1;
    return 3;
  },
  enumerable: false,
  configurable: true,
});
console.log("own non-enumerable accessor:", hex(hiddenAccessor).length, "getter runs", hiddenGets);

// Own enumerable accessor: validation and the spread both read it.
let visibleGets = 0;
const visibleAccessor = {};
Object.defineProperty(visibleAccessor, "maxConcurrentStreams", {
  get() {
    visibleGets += 1;
    return 3;
  },
  enumerable: true,
  configurable: true,
});
console.log("own enumerable accessor:", hex(visibleAccessor), "getter runs", visibleGets);

// Inherited member: read by validation, never packed.
let inheritedGets = 0;
const inherited = Object.create({
  get maxConcurrentStreams() {
    inheritedGets += 1;
    return 3;
  },
});
console.log("inherited:", hex(inherited).length, "getter runs", inheritedGets);

// A defined flag is read twice by validation (undefined test, then typeof
// test) and once more by the spread when it is enumerable.
for (const [label, enumerable] of [
  ["non-enumerable flag", false],
  ["enumerable flag", true],
]) {
  let flagGets = 0;
  const record = {};
  Object.defineProperty(record, "enablePush", {
    get() {
      flagGets += 1;
      return true;
    },
    enumerable,
    configurable: true,
  });
  console.log(label + ":", hex(record), "getter runs", flagGets);
}

// Getter order: validation first (headerTableSize then maxFrameSize, in
// Node's order), then the spread in the record's own key order, which reads
// the unknown getter too.
const firstReads = [];
const ordered = {};
for (const [key, value] of [
  ["maxFrameSize", 16384],
  ["unknown", 7],
  ["headerTableSize", 4096],
]) {
  Object.defineProperty(ordered, key, {
    get() {
      firstReads.push(key);
      return value;
    },
    enumerable: true,
    configurable: true,
  });
}
console.log("getter order:", hex(ordered), firstReads.join(","));

// An unknown getter runs during the spread and its throw propagates after
// validation has already read the known members.
try {
  http2.getPackedSettings({
    get headerTableSize() {
      return 4096;
    },
    get unknown() {
      throw new Error("unknown getter threw");
    },
  });
  console.log("throwing unknown: no error");
} catch (error) {
  console.log("throwing unknown:", error.message);
}

// The second read is the spread's, and packing applies ToUint32 to whatever
// number it answers: NaN and out-of-range values wrap, a non-number is
// dropped.
const secondRead = (key, first, second) => {
  let reads = 0;
  const record = {};
  Object.defineProperty(record, key, {
    get() {
      reads += 1;
      return reads === 1 ? first : second;
    },
    enumerable: true,
    configurable: true,
  });
  return record;
};
console.log("second read NaN:", hex(secondRead("headerTableSize", 4096, NaN)));
console.log("second read fraction:", hex(secondRead("maxConcurrentStreams", 3, 1.9)));
console.log("second read out of range:", hex(secondRead("headerTableSize", 4096, 1e12)));
console.log("second read string:", hex(secondRead("headerTableSize", 4096, "5")).length);

// An undefined customSettings names nothing and packs zero bytes.
console.log("customSettings undefined:", hex({ customSettings: undefined }).length);

// customSettings is read the way Node's validateSettings reads it: once for the
// object assertion and once for the undefined test, so a record always gets two
// reads, and the undefined test's defined value is read a third time for the
// payload. An own enumerable member is read once more by the spread, a
// non-enumerable one is never read by it. A getter that throws propagates from
// whichever read runs it, including the second read of a member the first read
// answered with a defined payload.
{
  let ownGets = 0;
  const own = {};
  Object.defineProperty(own, "customSettings", {
    get() {
      ownGets += 1;
      return undefined;
    },
    enumerable: true,
    configurable: true,
  });
  console.log("customSettings own getter:", hex(own).length, "getter runs", ownGets);
}
{
  let hiddenGets = 0;
  const configurable = {};
  Object.defineProperty(configurable, "customSettings", {
    get() {
      hiddenGets += 1;
      return undefined;
    },
    enumerable: false,
    configurable: true,
  });
  console.log("customSettings hidden getter:", hex(configurable).length, "getter runs", hiddenGets);
}
{
  let throwGets = 0;
  const throwing = {};
  Object.defineProperty(throwing, "customSettings", {
    get() {
      throwGets += 1;
      if (throwGets === 2) throw new Error("customSettings second read threw");
      return undefined;
    },
    enumerable: true,
    configurable: true,
  });
  try {
    hex(throwing);
    console.log("customSettings second read threw: no error");
  } catch (error) {
    console.log("customSettings second read threw:", error.message, "getter runs", throwGets);
  }
}
{
  let definedGets = 0;
  const definedThenThrows = {};
  Object.defineProperty(definedThenThrows, "customSettings", {
    get() {
      definedGets += 1;
      if (definedGets === 2) {
        throw new Error("customSettings second read threw after a payload");
      }
      return { 65000: 5 };
    },
    enumerable: true,
    configurable: true,
  });
  try {
    hex(definedThenThrows);
    console.log("customSettings defined then threw: no error");
  } catch (error) {
    console.log("customSettings defined then threw:", error.message, "getter runs", definedGets);
  }
}

// maxHeaderSize names the same setting as maxHeaderListSize; a record that
// names it still throws on an invalid value before anything is packed.
try {
  http2.getPackedSettings(hidden({}, "maxHeaderSize", -1));
  console.log("maxHeaderSize invalid: no error");
} catch (error) {
  console.log("maxHeaderSize invalid:", error.name, error.code, error.message);
}

// An invalid non-enumerable or inherited member still throws.
for (const [label, record] of [
  ["non-enumerable", hidden({}, "maxFrameSize", 1)],
  ["inherited", Object.create({ maxFrameSize: 1 })],
  ["non-enumerable flag", hidden({}, "enablePush", 1)],
]) {
  try {
    http2.getPackedSettings(record);
    console.log(label, "invalid: no error");
  } catch (error) {
    console.log(label, "invalid:", error.name, error.code, error.message);
  }
}

// Node's validation order: maxConcurrentStreams is checked after
// initialWindowSize and maxFrameSize, and maxHeaderSize before the flags.
for (const record of [
  { maxConcurrentStreams: -1, initialWindowSize: -1 },
  { maxConcurrentStreams: -1, maxFrameSize: 1 },
  { maxHeaderSize: -1, enablePush: 1 },
]) {
  try {
    http2.getPackedSettings(record);
    console.log("order: no error");
  } catch (error) {
    console.log("order:", error.message);
  }
}

// The argument itself: Node takes an object (an array is refused) and packs
// nothing for an absent record.
console.log("undefined:", http2.getPackedSettings().length);
for (const [label, value] of [
  ["array", []],
  ["number", 5],
  ["string", "x"],
  ["null", null],
]) {
  try {
    http2.getPackedSettings(value);
    console.log(label, "no error");
  } catch (error) {
    console.log(label, error.name, error.code, error.message);
  }
}

// session.settings(): the frame carries own enumerable members only; a
// non-object argument throws through both the typed and the checked-dynamic
// dispatch paths instead of sending an empty frame; and a getter that sends a
// nested settings() call while the outer record is being spread leaves the
// outer frame's record built on the nested one.
await new Promise((resolve) => {
  const server = http2.createServer();
  server.on("session", (session) => session.on("error", () => {}));
  server.listen(0, "127.0.0.1", () => {
    const client = http2.connect(`http://127.0.0.1:${server.address().port}`);
    client.on("error", () => {});
    client.on("connect", () => {
      const lines = [];
      /** @type {any} */
      const dynamic = client;
      for (const [label, value] of [
        ["number", 5],
        ["string", "x"],
        ["array", []],
        ["null", null],
        ["function", () => {}],
      ]) {
        for (const [path, session] of [
          ["typed", client],
          ["dynamic", dynamic],
        ]) {
          let typeThrown = "none";
          try {
            session.settings(value);
          } catch (error) {
            typeThrown = `${error.name} ${error.code}`;
          }
          lines.push(`settings ${path} ${label} ${typeThrown}`);
        }
      }
      client.settings(hidden({}, "maxConcurrentStreams", 2), (error) => {
        lines.push(`hidden ack ${error} ${client.localSettings.maxConcurrentStreams}`);
        client.settings({ maxConcurrentStreams: 2 }, (error2) => {
          lines.push(`enumerable ack ${error2} ${client.localSettings.maxConcurrentStreams}`);
          let thrown = "none";
          try {
            client.settings(hidden({}, "maxFrameSize", 1));
          } catch (error3) {
            thrown = `${error3.name} ${error3.code}`;
          }
          lines.push(`hidden invalid ${thrown}`);
          let unknownThrown = "none";
          try {
            client.settings({
              get unknown() {
                throw new Error("session unknown getter threw");
              },
            });
          } catch (error4) {
            unknownThrown = error4.message;
          }
          lines.push(`unknown getter ${unknownThrown}`);
          let definedThrowReads = 0;
          const definedThrow = {};
          Object.defineProperty(definedThrow, "customSettings", {
            get() {
              definedThrowReads += 1;
              if (definedThrowReads === 2) {
                throw new Error("session customSettings second read threw after a payload");
              }
              return { 65000: 5 };
            },
            enumerable: true,
            configurable: true,
          });
          let definedThrowThrown = "none";
          try {
            client.settings(definedThrow);
          } catch (errorDefined) {
            definedThrowThrown = `${errorDefined.message} reads=${definedThrowReads}`;
          }
          lines.push(`defined then threw ${definedThrowThrown}`);
          let nestedReads = 0;
          client.settings(
            {
              get maxConcurrentStreams() {
                nestedReads += 1;
                if (nestedReads === 2) client.settings({ initialWindowSize: 100000 });
                return 4;
              },
            },
            (error5) => {
              lines.push(
                `nested ack ${error5} window=${client.localSettings.initialWindowSize}` +
                  ` streams=${client.localSettings.maxConcurrentStreams} reads=${nestedReads}`,
              );
              client.settings(undefined, (error6) => {
                lines.push(`undefined ack ${error6}`);
                client.close(() =>
                  server.close(() => {
                    for (const line of lines.sort()) console.log(line);
                    resolve(undefined);
                  }),
                );
              });
            },
          );
        });
      });
    });
  });
});
