import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { jsxEmitPlan, jsxPragmas, lowerJsx } from "./jsx-source.js";
import { checkPreflight, loadProgram } from "./program-node.js";
import * as ts from "./ts7/adapter.js";
import { parseSourceFile } from "./ts7/source-parser-node.js";

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

/** A project whose JSX runtime types the attribute callbacks, with the
 * extension the test file uses for its entry. */
function project(file: string, source: string): string {
  const directory = mkdtempSync(join(tmpdir(), "scriptc-jsx-context-"));
  directories.push(directory);
  writeFileSync(
    join(directory, "package.json"),
    JSON.stringify({
      type: "module",
      imports: {
        "#jsx": "./runtime/index.ts",
        "#jsx/jsx-runtime": "./runtime/jsx-runtime.ts",
      },
    }),
  );
  writeFileSync(
    join(directory, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        allowJs: true,
        checkJs: true,
        strict: true,
        module: "nodenext",
        jsx: "react-jsx",
        jsxImportSource: "#jsx",
        noEmit: true,
      },
    }),
  );
  mkdirSync(join(directory, "runtime"), { recursive: true });
  writeFileSync(join(directory, "runtime", "index.ts"), "export const name = '#jsx';\n");
  writeFileSync(
    join(directory, "runtime", "jsx-runtime.ts"),
    [
      "export interface Props { [name: string]: unknown }",
      "export interface Element { type: string | ((props: any) => Element); props: Props; key: string | undefined }",
      "export const Fragment = '#fragment';",
      "export function jsx(type: string | ((props: any) => Element), props: Props, key?: unknown): Element {",
      "  return { type, props, key: key === undefined ? undefined : String(key) };",
      "}",
      "export const jsxs = jsx;",
      "export namespace JSX {",
      "  export type Element = import('./jsx-runtime.js').Element;",
      "  export interface ElementChildrenAttribute { children: {} }",
      "  export interface IntrinsicElements {",
      "    button: { onClick?: (event: { x: number; label: string }) => void; children?: unknown; key?: unknown };",
      "    div: { children?: unknown; key?: unknown };",
      "  }",
      "}",
      "",
    ].join("\n"),
  );
  mkdirSync(join(directory, "app"), { recursive: true });
  const entry = join(directory, "app", file);
  writeFileSync(entry, source);
  return entry;
}

/** The type of every parameter named `event` in the lowering program. */
function parameterTypes(load: ReturnType<typeof loadProgram>, entry: string): string[] {
  const program = load.program;
  const checker = program.getTypeChecker();
  const sf = program.getSourceFile(entry);
  if (sf === undefined) return [];
  const types: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isParameter(node) && ts.isIdentifier(node.name) && node.name.text === "event")
      types.push(checker.typeToString(checker.getTypeAtLocation(node.name)));
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return types;
}

test("an inline JSX callback keeps the attribute's parameter types", () => {
  const source = `export const a = <button onClick={(event) => event.x + event.label.length} />;\n`;
  const entry = project("app.tsx", source);
  const load = loadProgram(entry);
  try {
    const lowered = load.jsxSources?.get(entry);
    expect(lowered).toBeDefined();
    expect(lowered!.text).toContain(") as ((event: { x: number; label: string; }) => void)");
    expect(checkPreflight(load)).toEqual([]);
    // The arrow's parameter and the cast type's parameter both read
    // through the JSX attribute type.
    expect(parameterTypes(load, entry)).toEqual([
      "{ x: number; label: string; }",
      "{ x: number; label: string; }",
    ]);
  } finally {
    load.dispose();
  }
});

test("an inline JSX callback in JavaScript keeps its current lowering", () => {
  const source = `export const a = <button onClick={(event) => event.x} />;\n`;
  const entry = project("app.jsx", source);
  const load = loadProgram(entry);
  try {
    const lowered = load.jsxSources?.get(entry);
    expect(lowered).toBeDefined();
    expect(lowered!.text).not.toContain(") as ");
    expect(checkPreflight(load)).toEqual([]);
  } finally {
    load.dispose();
  }
});

test("a callback the JSX site does not type is left alone", () => {
  const source = `const items = [1, 2];\nexport const a = <div>{items.map((event) => event)}</div>;\n`;
  const entry = project("app.tsx", source);
  const load = loadProgram(entry);
  try {
    const lowered = load.jsxSources?.get(entry);
    expect(lowered).toBeDefined();
    expect(lowered!.text).not.toContain(") as ");
    expect(checkPreflight(load)).toEqual([]);
  } finally {
    load.dispose();
  }
});

test("a file whose slots need no contextual types rewrites exactly as before", () => {
  const source = [
    "const items = [1, 2];",
    "const onClick = (event: { button: number }) => event.button;",
    "export const a = <button onClick={onClick} />;",
    "export const b = <div>{items.map((item) => item)}</div>;",
    "",
  ].join("\n");
  const entry = project("app.tsx", source);
  const load = loadProgram(entry);
  try {
    const lowered = load.jsxSources?.get(entry);
    const plan = jsxEmitPlan({ jsx: "react-jsx", jsxImportSource: "#jsx" }, jsxPragmas(source));
    expect(lowered!.text).toBe(lowerJsx(parseSourceFile(entry, source, "tsx"), plan).text);
  } finally {
    load.dispose();
  }
});

test("a component's module-private callback type keeps the slot typed", () => {
  const entry = project(
    "app.tsx",
    [
      'import { Row, Slot } from "./widgets.js";',
      "export const picked: string[] = [];",
      "export const row = <Row onPick={(event) => picked.push(`${event.id}:${event.label}`)} />;",
      "export const spread = <Row {...{ onPick: (event) => picked.push(String(event.id)) }} />;",
      "export const slot = <Slot title='s'>{(event) => picked.push(event.label)}</Slot>;",
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(dirname(entry), "widgets.tsx"),
    [
      "interface PickEvent { id: number; label: string }",
      "interface RowProps { onPick?: (event: PickEvent) => void }",
      "export function Row(props: RowProps) {",
      "  return <button onClick={() => props.onPick?.({ id: 1, label: 'x' })} />;",
      "}",
      "export function Slot(props: { title: string; children: (event: PickEvent) => void }) {",
      "  return <div>{props.title}</div>;",
      "}",
      "",
    ].join("\n"),
  );
  const load = loadProgram(entry);
  try {
    // The emitted constraint reads the props type through the tag, because
    // `PickEvent` is not visible from this file.
    const lowered = load.jsxSources?.get(entry);
    expect(lowered!.text).toMatch(/as __jsx_known<__jsx_props<typeof Row>>\["onPick"\]/);
    expect(lowered!.text).toMatch(
      /as __jsx_partial<__jsx_known<__jsx_props<typeof Row>> & \{ ref\?: any; key\?: any \}>/,
    );
    expect(lowered!.text).toMatch(/as __jsx_known<__jsx_props<typeof Slot>>\["children"\]/);
    // The helpers are declared in the file with names no identifier uses.
    expect(lowered!.text).toContain("type __jsx_props<T> =");
    expect(lowered!.text).toContain("type __jsx_known<T> =");
    expect(lowered!.text).toContain("type __jsx_partial<T> =");
    expect(checkPreflight(load)).toEqual([]);
  } finally {
    load.dispose();
  }
});

test("a discriminated union of props types each arm's callback", () => {
  const entry = project(
    "app.tsx",
    [
      'import { Choice } from "./choice.js";',
      "export const picked: string[] = [];",
      'export const left = <Choice kind="left" onPick={(event) => picked.push(String(event.left))} />;',
      'export const right = <Choice kind="right" onPick={(event) => picked.push(event.right)} />;',
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(dirname(entry), "choice.tsx"),
    [
      "interface LeftEvent { left: number }",
      "interface RightEvent { right: string }",
      "export type ChoiceProps =",
      '  | { kind: "left"; onPick?: (event: LeftEvent) => void }',
      '  | { kind: "right"; onPick?: (event: RightEvent) => void };',
      "export function Choice(props: ChoiceProps) {",
      "  return <button onClick={() => props.onPick?.({ left: 1 } as never)} />;",
      "}",
      "",
    ].join("\n"),
  );
  const load = loadProgram(entry);
  try {
    const lowered = load.jsxSources?.get(entry);
    // The discriminant selects the arm; indexing the whole union would lose it.
    expect(lowered!.text).toContain('type __jsx_discriminants = { kind: "left" };');
    expect(lowered!.text).toMatch(/__jsx_arm<.+typeof Choice>>, __jsx_discriminants>\["onPick"\]/);
    expect(lowered!.text).toContain('type __jsx_discriminants_1 = { kind: "right" };');
    expect(lowered!.text).toMatch(
      /__jsx_arm<.+typeof Choice>>, __jsx_discriminants_1>\["onPick"\]/,
    );
    expect(checkPreflight(load)).toEqual([]);
  } finally {
    load.dispose();
  }
});

test("a discriminant whose member type is a union selects the arm that accepts the literal", () => {
  const entry = project(
    "app.tsx",
    [
      'import { Tabs } from "./tabs.js";',
      "export const picked: string[] = [];",
      'export const a = <Tabs kind="a" onChange={(event) => picked.push(String(event))} />;',
      'export const b = <Tabs kind="b" onChange={(event) => picked.push(String(event))} />;',
      'export const c = <Tabs kind="c" onChange={(event) => picked.push(event)} />;',
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(dirname(entry), "tabs.tsx"),
    [
      "export type TabsProps =",
      "  | { kind: 'a' | 'b'; onChange: (x: number) => number }",
      "  | { kind: 'c'; onChange: (x: string) => number };",
      "export function Tabs(props: TabsProps) {",
      "  return <button onClick={() => props.onChange(1 as never)} />;",
      "}",
      "",
    ].join("\n"),
  );
  const load = loadProgram(entry);
  try {
    // Both literals select the union-literal arm, which the arm helper keeps
    // because its member type accepts the literal.
    const lowered = load.jsxSources?.get(entry);
    expect(lowered!.text).toContain('type __jsx_discriminants = { kind: "a" };');
    expect(lowered!.text).toMatch(/__jsx_arm<.+typeof Tabs>>, __jsx_discriminants>\["onChange"\]/);
    expect(lowered!.text).toContain('type __jsx_discriminants_1 = { kind: "b" };');
    expect(lowered!.text).toMatch(
      /__jsx_arm<.+typeof Tabs>>, __jsx_discriminants_1>\["onChange"\]/,
    );
    expect(lowered!.text).toContain('type __jsx_discriminants_2 = { kind: "c" };');
    expect(lowered!.text).toMatch(
      /__jsx_arm<.+typeof Tabs>>, __jsx_discriminants_2>\["onChange"\]/,
    );
    expect(checkPreflight(load)).toEqual([]);
    // The arrow's parameter reads the arm the discriminant selects.
    expect(parameterTypes(load, entry)).toEqual(["number", "number", "string"]);
  } finally {
    load.dispose();
  }
});

test("an optional discriminant selects the arm that omits the member", () => {
  const entry = project(
    "app.tsx",
    [
      'import { Toggle } from "./toggle.js";',
      "export const picked: string[] = [];",
      "export const on = <Toggle active={true} onChange={(event) => picked.push(String(event))} />;",
      "export const off = <Toggle active={false} onChange={(event) => picked.push(event)} />;",
      "export const omitted = <Toggle onChange={(event) => picked.push(event)} />;",
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(dirname(entry), "toggle.tsx"),
    [
      "export type ToggleProps =",
      "  | { active: true; onChange: (x: number) => number }",
      "  | { active?: false; onChange: (x: string) => number };",
      "export function Toggle(props: ToggleProps) {",
      "  return <div>{String(props.onChange)}</div>;",
      "}",
      "",
    ].join("\n"),
  );
  const load = loadProgram(entry);
  try {
    const lowered = load.jsxSources?.get(entry);
    // The optional member selects its arm: the arm helper tests whether the
    // member accepts the literal, not whether the arm has a required one. An
    // element that omits it gives the optional discriminant `undefined`.
    expect(lowered!.text).toContain("type __jsx_discriminants = { active: true };");
    expect(lowered!.text).toMatch(
      /__jsx_arm<.+typeof Toggle>>, __jsx_discriminants>\["onChange"\]/,
    );
    expect(lowered!.text).toContain("type __jsx_discriminants_1 = { active: false };");
    expect(lowered!.text).toMatch(
      /__jsx_arm<.+typeof Toggle>>, __jsx_discriminants_1>\["onChange"\]/,
    );
    // The omitted discriminant comes from the props type, so it is spelled
    // once in a shared alias the site names.
    expect(lowered!.text).toContain("type __jsx_discriminants_2 = { active: undefined };");
    expect(lowered!.text).toMatch(
      /__jsx_arm<.+typeof Toggle>>, __jsx_discriminants_2>\["onChange"\]/,
    );
    expect(checkPreflight(load)).toEqual([]);
    // An element that omits the discriminant keeps the printed contextual
    // type of the arm with no `active`.
    expect(parameterTypes(load, entry)).toEqual(["number", "string", "string"]);
  } finally {
    load.dispose();
  }
});

test("an arm whose discriminant member is wider stays excluded by the element's other discriminants", () => {
  const entry = project(
    "app.tsx",
    [
      'import { Panel } from "./panel.js";',
      "export const picked: string[] = [];",
      'export const small = <Panel kind="left" size="s" onPick={(event) => picked.push(String(event))} onPreview={(event) => picked.push(String(event))} />;',
      'export const large = <Panel kind="left" size="l" onPick={(event) => picked.push(event)} />;',
      'export const other = <Panel kind="top" size="l" onPick={(event) => picked.push(event)} />;',
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(dirname(entry), "panel.tsx"),
    [
      "export type PanelProps =",
      "  | { kind: 'left'; size: 's'; onPick: (x: number) => number; onPreview?: (x: number) => number }",
      "  | { kind: string; size: 'l'; onPick: (x: string) => number };",
      "export function Panel(props: PanelProps) {",
      "  return <div>{String(props.onPick)}</div>;",
      "}",
      "",
    ].join("\n"),
  );
  const load = loadProgram(entry);
  try {
    // `kind: string` accepts "left" too; the checker excludes that arm through
    // `size`, so the helper is given every discriminant, not the first one.
    const lowered = load.jsxSources?.get(entry);
    expect(lowered!.text).toContain('type __jsx_discriminants = { kind: "left"; size: "s" };');
    expect(lowered!.text).toMatch(/__jsx_arm<.+typeof Panel>>, __jsx_discriminants>\["onPick"\]/);
    expect(lowered!.text).toContain('type __jsx_discriminants_1 = { kind: "left"; size: "l" };');
    expect(lowered!.text).toMatch(/__jsx_arm<.+typeof Panel>>, __jsx_discriminants_1>\["onPick"\]/);
    expect(lowered!.text).toMatch(
      /__jsx_arm<.+typeof Panel>>, __jsx_discriminants>\["onPreview"\]/,
    );
    expect(checkPreflight(load)).toEqual([]);
    expect(parameterTypes(load, entry)).toEqual(["number", "number", "string", "string"]);
  } finally {
    load.dispose();
  }
});

test("an omitted optional discriminant excludes the arms that require it", () => {
  const entry = project(
    "app.tsx",
    [
      'import { Panel } from "./panel.js";',
      "export const picked: string[] = [];",
      'export const left = <Panel kind="left" onPick={(event) => picked.push(String(event))} />;',
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(dirname(entry), "panel.tsx"),
    [
      "export type PanelProps =",
      "  | { kind: 'left'; size?: 's'; onPick: (x: number) => number }",
      "  | { kind: string; size: 'l'; onPick: (x: string) => number };",
      "export function Panel(props: PanelProps) {",
      "  return <div>{String(props.onPick)}</div>;",
      "}",
      "",
    ].join("\n"),
  );
  const load = loadProgram(entry);
  try {
    // The checker reads the omitted `size` as `undefined`, which only the
    // first arm accepts.
    const lowered = load.jsxSources?.get(entry);
    expect(lowered!.text).toContain(
      'type __jsx_discriminants = { kind: "left"; size: undefined };',
    );
    expect(lowered!.text).toMatch(/__jsx_arm<.+typeof Panel>>, __jsx_discriminants>\["onPick"\]/);
    expect(checkPreflight(load)).toEqual([]);
    expect(parameterTypes(load, entry)).toEqual(["number"]);
  } finally {
    load.dispose();
  }
});

/** A component whose union props type has `optional` optional discriminants,
 * each of which an element that omits it needs to exclude one arm, and an
 * entry with `uses` elements that omit them all. */
function omittedDiscriminantsProject(optional: number, uses: number): string {
  // Every arm has every member, so each is a discriminant of the union.
  const members = (required: number): string =>
    Array.from({ length: optional }, (_, i) =>
      i === required ? `o${i}: 'y'` : `o${i}?: 'x'`,
    ).join("; ");
  const arms = Array.from(
    { length: optional },
    (_, i) => `  | { kind: 'a'; ${members(i)}; onPick: (x: string) => number }`,
  );
  const lines = ['import { Wide } from "./wide.js";', "export const picked: string[] = [];"];
  for (let i = 0; i < uses; i++)
    lines.push(
      `export const use${i} = <Wide kind="a" onPick={(event) => picked.push(String(event))} />;`,
    );
  const entry = project("app.tsx", [...lines, ""].join("\n"));
  writeFileSync(
    join(dirname(entry), "wide.tsx"),
    [
      "export type WideProps =",
      `  | { kind: 'a'; ${members(-1)}; onPick: (x: number) => number }`,
      ...arms.map((arm, i) => (i === arms.length - 1 ? `${arm};` : arm)),
      "export function Wide(props: WideProps) {",
      "  return <div>{String(props.onPick)}</div>;",
      "}",
      "",
    ].join("\n"),
  );
  return entry;
}

test("omitted optional discriminants are spelled once however many elements omit them", () => {
  const optional = 30;
  const lowered = (uses: number): string => {
    const entry = omittedDiscriminantsProject(optional, uses);
    const load = loadProgram(entry);
    try {
      return load.jsxSources!.get(entry)!.text;
    } finally {
      load.dispose();
    }
  };
  const few = lowered(50);
  const many = lowered(400);
  // Each further element adds its own text and the site's constraint, not the
  // props type's discriminants: going from 50 to 400 elements grows the file
  // by less per element than one spelling of the discriminants.
  const discriminants = `{ ${Array.from({ length: optional }, (_, i) => `o${i}: undefined`).join("; ")} }`;
  const perUse = (many.length - few.length) / 350;
  expect(perUse).toBeLessThan(discriminants.length);
  for (const [text, uses] of [
    [few, 50],
    [many, 400],
  ] as const) {
    // One declaration spells every omitted discriminant; each site names it.
    expect(text.match(/type __jsx_discriminants\b/g)).toHaveLength(1);
    expect(text.match(/o0: undefined/g)).toHaveLength(1);
    expect(text.match(/__jsx_arm<[^;]*, __jsx_discriminants>\["onPick"\]/g)).toHaveLength(uses);
  }
  const entry = omittedDiscriminantsProject(optional, 2);
  const load = loadProgram(entry);
  try {
    expect(checkPreflight(load)).toEqual([]);
    expect(parameterTypes(load, entry)).toEqual(["number", "number"]);
  } finally {
    load.dispose();
  }
});

test("a spread on a union props type names the props type rather than printing it", () => {
  const entry = project(
    "app.tsx",
    [
      'import { Panel } from "./panel.js";',
      "export const picked: string[] = [];",
      'export const left = <Panel {...{ kind: "left", onPick: (event) => picked.push(String(event)) }} />;',
      'export const top = <Panel {...{ kind: "top", onPick: (event) => picked.push(event) }} />;',
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(dirname(entry), "panel.tsx"),
    [
      "export function Panel(",
      "  props:",
      "    | { kind: 'left'; onPick: (x: number) => number }",
      "    | { kind: 'top'; onPick: (x: string) => number },",
      ") {",
      "  return <div>{String(props.onPick)}</div>;",
      "}",
      "",
    ].join("\n"),
  );
  const load = loadProgram(entry);
  try {
    // The props type is anonymous, so printing it would spell every arm at
    // every spread; the partial helper distributes over the union instead.
    const lowered = load.jsxSources?.get(entry);
    expect(lowered!.text).not.toContain("kind: 'left'");
    expect(
      lowered!.text.match(
        /__jsx_partial<__jsx_known<__jsx_props<typeof Panel>> & \{ ref\?: any; key\?: any \}>/g,
      ),
    ).toHaveLength(2);
    expect(checkPreflight(load)).toEqual([]);
    expect(parameterTypes(load, entry)).toEqual(["number", "string"]);
  } finally {
    load.dispose();
  }
});

test("a discriminant value the rewrite cannot spell keeps the printed contextual type", () => {
  const entry = project(
    "app.tsx",
    [
      'import { Kind, Panel } from "./panel.js";',
      "export const picked: string[] = [];",
      'export const left = <Panel kind={Kind.Left} label="x" onPick={(event) => picked.push(String(event))} />;',
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(dirname(entry), "panel.tsx"),
    [
      "export enum Kind { Left = 'left', Right = 'right' }",
      "export type PanelProps =",
      "  | { kind: Kind.Left; label: 'x' | 'y'; onPick: (x: number) => number }",
      "  | { kind: Kind.Right; label: 'x'; onPick: (x: string) => number };",
      "export function Panel(props: PanelProps) {",
      "  return <div>{String(props.onPick)}</div>;",
      "}",
      "",
    ].join("\n"),
  );
  const load = loadProgram(entry);
  try {
    // The checker narrows by `kind`; a helper given only `label` would keep
    // both arms.
    const lowered = load.jsxSources?.get(entry);
    expect(lowered!.text).not.toContain("__jsx_arm<");
    expect(checkPreflight(load)).toEqual([]);
    expect(parameterTypes(load, entry)).toEqual(["number"]);
  } finally {
    load.dispose();
  }
});

test("a local Parameters, Partial, NonNullable or InstanceType does not capture the helpers", () => {
  const entry = project(
    "app.tsx",
    [
      'import { Shadowed } from "./shadow.js";',
      'type Parameters<T> = "shadow";',
      'type Partial<T> = "shadow";',
      'type NonNullable<T> = "shadow";',
      'type InstanceType<T> = "shadow";',
      "export const picked: string[] = [];",
      "export const shadowed = <Shadowed onPick={(event) => picked.push(String(event.id))} />;",
      "export type Used = [Parameters<never>, Partial<never>, NonNullable<never>, InstanceType<never>];",
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(dirname(entry), "shadow.tsx"),
    [
      "interface Hidden { id: number }",
      "export function Shadowed(props: { onPick?: (event: Hidden) => void }) {",
      "  return <button onClick={() => props.onPick?.({ id: 1 })} />;",
      "}",
      "",
    ].join("\n"),
  );
  const load = loadProgram(entry);
  try {
    const lowered = load.jsxSources?.get(entry);
    expect(lowered!.text).toMatch(/as __jsx_known<__jsx_props<typeof Shadowed>>\["onPick"\]/);
    expect(lowered!.text).not.toContain("Parameters<typeof");
    expect(lowered!.text).not.toContain("InstanceType<typeof");
    expect(checkPreflight(load)).toEqual([]);
  } finally {
    load.dispose();
  }
});

test("several children are each typed by their own member", () => {
  const entry = project(
    "app.tsx",
    [
      'import { Pair, Many } from "./pair.js";',
      "export const picked: string[] = [];",
      "export const pair = (",
      "  <Pair>",
      "    {(event) => picked.push(String(event.one))}",
      "    {(event) => picked.push(event.two)}",
      "  </Pair>",
      ");",
      "export const many = (",
      "  <Many>",
      "    {(event) => picked.push(String(event.one))}",
      "    {(event) => picked.push(String(event.one + 1))}",
      "  </Many>",
      ");",
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(dirname(entry), "pair.tsx"),
    [
      "interface First { one: number }",
      "interface Second { two: string }",
      "export function Pair(props: { children: [(event: First) => void, (event: Second) => void] }) {",
      "  return <div />;",
      "}",
      "export function Many(props: { children: ((event: First) => void)[] }) {",
      "  return <div />;",
      "}",
      "",
    ].join("\n"),
  );
  const load = loadProgram(entry);
  try {
    const lowered = load.jsxSources?.get(entry);
    expect(lowered!.text).toMatch(/typeof Pair>>\["children"\]\[0\]/);
    expect(lowered!.text).toMatch(/typeof Pair>>\["children"\]\[1\]/);
    expect(lowered!.text).toMatch(/typeof Many>>\["children"\]\[0\]/);
    expect(lowered!.text).toMatch(/typeof Many>>\["children"\]\[1\]/);
    expect(checkPreflight(load)).toEqual([]);
  } finally {
    load.dispose();
  }
});

test("a union props type builds the element's props object at the selected arm", () => {
  const entry = project(
    "app.tsx",
    [
      "type ToggleProps =",
      "  | { active: true; label: (value: number) => string }",
      "  | { active?: false; label: (value: string) => string };",
      "export function Toggle(props: ToggleProps): import('#jsx/jsx-runtime').Element {",
      "  return props.active ? <div /> : <div />;",
      "}",
      "export const on = <Toggle active={true} label={(value) => `on:${value + 1}`} />;",
      "export const off = <Toggle active={false} label={(value) => `off:${value.length}`} />;",
      "export const omitted = <Toggle label={(value) => `omit:${value.length}`} />;",
      "",
    ].join("\n"),
  );
  const load = loadProgram(entry);
  try {
    // `{ active: false }` fits the `{ active: true }` arm's storage too, so a
    // props object built at the runtime call's wide parameter type loses the
    // arm the checker proved. Each element's object names its own arm.
    const lowered = load.jsxSources?.get(entry);
    expect(lowered!.text).toContain("type __jsx_discriminants = { active: true };");
    expect(lowered!.text).toContain("type __jsx_discriminants_1 = { active: false };");
    expect(lowered!.text).toContain("type __jsx_discriminants_2 = { active: undefined };");
    expect(lowered!.text).toMatch(
      /\}\) as __jsx_arm<__jsx_known<__jsx_props<typeof Toggle>>, __jsx_discriminants>/,
    );
    expect(lowered!.text).toMatch(
      /\}\) as __jsx_arm<__jsx_known<__jsx_props<typeof Toggle>>, __jsx_discriminants_1>/,
    );
    expect(lowered!.text).toMatch(
      /\}\) as __jsx_arm<__jsx_known<__jsx_props<typeof Toggle>>, __jsx_discriminants_2>/,
    );
    expect(checkPreflight(load)).toEqual([]);
  } finally {
    load.dispose();
  }
});
