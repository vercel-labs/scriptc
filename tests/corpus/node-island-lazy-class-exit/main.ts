// @requires-libnode
// A native class instance crosses into an island after the island started,
// so its class-method table registers while Node runs. The island keeps the
// instance and uses it from its 'beforeExit'/'exit' listeners and from the
// microtasks their handlers queue: the exit ordering must let Node's
// shutdown work finish before any native table or export is released.
import { start, install } from "exit-pkg";

start();

class Late {
  label(): string {
    return "late-native";
  }
}

install(new Late());
