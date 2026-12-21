// A namespace of codecs in one object literal, the shape generated protobuf
// code exports. The program reads two of its entries by constant keys.
export const proto = {
  Message0: {
    encode(value) {
      return new Uint8Array([value.id & 255, 0]);
    },
    decode(data) {
      return { id: data[0], kind: 0 };
    },
  },
  Message1: {
    encode(value) {
      return new Uint8Array([value.id & 255, 1]);
    },
    decode(data) {
      return { id: data[0], kind: 1 };
    },
  },
  Message2: {
    encode(value) {
      return new Uint8Array([value.id & 255, 2]);
    },
    decode(data) {
      return { id: data[0], kind: 2 };
    },
  },
  version: 3,
  label: "codecs",
};

// The same shape, enumerated: every key stays observable.
export const listed = {
  a: { run: () => "a" },
  b: { run: () => "b" },
  c: 3,
};
