// The dead module defines a class whose computed member name writes when the
// class statement evaluates. Node runs that when the barrel loads the module.

import { used } from "fixturepkg";

console.log(used());
