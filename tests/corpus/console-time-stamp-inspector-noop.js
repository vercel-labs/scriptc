// console.timeStamp, console.profile and console.profileEnd without an
// inspector: Node evaluates every argument, applies ToString to the first,
// prints nothing and ignores the rest.
console.timeStamp("a", 1, { x: 1 });
console.timeStamp("label", { toString() { throw new Error("ignored"); } });
const stamp = console.timeStamp;
stamp("stored", 1, 2);

let noted = 0;
function note() { noted++; return 1; }
try { console.timeStamp(Symbol("x")); } catch (error) { console.log("sym", error.message); }
const bad = { toString() { throw new Error("boom"); } };
try { console.timeStamp(bad, note()); } catch (error) { console.log("threw", error.message); }
console.log("noted", noted);

try { console.profile(bad); } catch (error) { console.log("profile", error.message); }
try { console.profileEnd(bad); } catch (error) { console.log("profileEnd", error.message); }
console.timeStamp();
console.log("done");
