import { readEarly } from "./main.ts";
import "./wait.ts";
console.log("dep reads", readEarly());
