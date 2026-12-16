import { requireModule } from "@scriptc/node";

const island = requireModule("./error-properties.cjs");
try {
  island.fail();
} catch (caught) {
  const error = caught as Error & { code?: string };
  Object.assign(error, {
    name: "Assigned", message: "message", stack: "stack", code: "E_ASSIGN", cause: "cause",
  });
  console.log(island.same(error), island.summary());
  error.name = "TypedName";
  error.message = "TypedMessage";
  error.stack = "TypedStack";
  error.code = "E_TYPED";
  error.cause = "TypedCause";
  console.log("typed", island.summary(), error.toString());
  const saved = error.toString;
  island.replaceToString();
  console.log("saved", saved.call(error), error.toString());
  island.getterToString();
  const getterMethod = error.toString;
  console.log("extract", island.methodReads());
  island.replaceToString();
  console.log("getter method", getterMethod.call(error), island.methodReads());
  island.mutate();
  console.log(error.name, error.message, error.stack, error.code, error.cause);
  try {
    Object.assign(error, island.partial());
  } catch (thrown) {
    console.log("getter", island.sentinel(thrown), error.message, island.lateReads());
  }
  island.rejectCode();
  try {
    Object.assign(error, { message: "setter partial", code: "rejected", name: "late" });
  } catch (thrown) {
    console.log("setter", island.sentinel(thrown), error.message, error.code, error.name);
  }
  island.observeName();
  console.log("unrelated", error.message, island.nameReads());
  console.log("name", error.name, island.nameReads());
  island.removeOptional();
  console.log("absent", error.stack === undefined, error.code === undefined, error.cause === undefined);
  console.log("in", "stack" in error, "code" in error, "cause" in error, "name" in error);
  console.log("typeof", typeof error.code === "undefined", typeof error.code === "string");
}
