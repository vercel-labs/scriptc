"use strict";
// The shape a bundler emits for an environment-dependent whole export:
// a short circuit whose right operand is a comma list holding the
// `module.exports =` write among its elements (React 19's development bundles).
const enabled = true;
enabled &&
  ((module.exports = function (x) {
    return { doubled: x * 2 };
  }),
  (module.exports.default = module.exports),
  Object.defineProperty(module.exports, "__esModule", { value: !0 }));
