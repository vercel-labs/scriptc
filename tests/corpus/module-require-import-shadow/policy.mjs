export default {
  require(id) {
    return {
      readFileSync: (p) => `policy:${id}:${p}`,
      inspect: (v) => `policy-inspect:${v}`,
    };
  },
};
