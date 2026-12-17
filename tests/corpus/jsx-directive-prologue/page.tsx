"use client"
// The module directive ends at the line break, so the runtime import the JSX
// needs is written after a separator of its own.
export function clientPage() {
  return (
    <div id="page">
      <span>client</span>
      {" "}
      <span>{1 + 1}</span>
    </div>
  );
}
