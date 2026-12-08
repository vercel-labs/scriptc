import { Shadowed } from "shadowlib";

const s = new Shadowed((v: string) => console.log("OWN", v));
s.next("hello");
