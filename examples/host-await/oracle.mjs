import { run } from "./handler.mts";

const scenario = process.argv[2];
const read = async (request) => {
  if (scenario === "reject") throw new Error("host rejected");
  if (scenario === "cancel") throw new Error("host cancelled");
  return `reply(${request})`;
};
const results = await Promise.allSettled([" alpha ", "beta "].map((input) => run(input, read)));
for (const result of results.reverse()) {
  console.log(result.status === "fulfilled" ? result.value : result.reason.message);
}
