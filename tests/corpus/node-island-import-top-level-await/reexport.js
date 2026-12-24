// A program module that re-exports an asynchronous island's names: the
// module loads the island asynchronously and its export bindings are the
// island's own, so its importer waits for both.
export { ready as reexportedReady, order as reexportedOrder } from "asyncisland";
