"use strict";
class IslandError extends Error {
  constructor(message, extra) {
    super(message);
    this.name = "IslandError";
    this.extra = extra;
  }
}
class Deep extends IslandError {}
class Plain extends Error {}

const kinds = {
  Error: () => new Error("plain"),
  TypeError: () => new TypeError("type"),
  RangeError: () => new RangeError("range"),
  custom: () => new IslandError("custom", { k: 1 }),
  deep: () => new Deep("deep", [1, 2]),
  plainClass: () => new Plain("plain class"),
  renamed: () => {
    const error = new Error("renamed");
    error.name = "Whatever";
    return error;
  },
  nomessage: () => new Error(),
  assert: () => {
    try {
      require("node:assert").strictEqual(1, 2);
    } catch (error) {
      return error;
    }
  },
  abort: () => new DOMException("aborted", "AbortError"),
  nested: () => new Error("outer", { cause: new IslandError("inner", { k: 2 }) }),
};

exports.kinds = Object.keys(kinds);
exports.throwKind = (kind) => {
  throw kinds[kind]();
};
exports.IslandError = IslandError;
exports.Deep = Deep;
exports.Plain = Plain;
