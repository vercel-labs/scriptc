// Node always defines the process global, so `process?.env.X` and
// `process?.platform` are the plain reads; Node is the oracle.
const value = process?.env.SCRIPTC_TEST_ENV;
const platform = process?.platform;
console.log(typeof value, value);
console.log(typeof platform, platform !== undefined);
const alias = process;
console.log(alias?.env.SCRIPTC_TEST_ENV);
