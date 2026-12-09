// The runtime object an ESM module exports. Its enums are plain objects in
// the JavaScript (numeric members carry tsc's reverse entries); the sibling
// declaration below is the only place they are typed.
export const proto = {
  History: {
    Kind: { PARTIAL: 1, "1": "PARTIAL", FULL: 2, "2": "FULL" },
  },
  Status: {
    Name: { OK: "ok", FAILED: "failed" },
  },
  deep: { a: { b: { Level: { HIGH: 3, "3": "HIGH" } } } },
};
