// A module can be unread and still declare classes whose vtable names its
// member functions: the module's initializer must stay so the emitter
// never leaves a class whose members are gone.
import { used } from "./barrel.ts";

console.log(used());
