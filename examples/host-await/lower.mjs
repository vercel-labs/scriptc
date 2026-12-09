import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript5";

const [path, destination] = process.argv.slice(2);
if (!path || !destination) throw new Error("Usage: node lower.mjs handler.mts output-directory");
const file = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
function reject(node, message) {
  const { line, character } = file.getLineAndCharacterOfPosition(node.getStart(file));
  throw new Error(`${path}:${line + 1}:${character + 1} HOSTAWAIT001 ${message}`);
}
function requireName(binding) {
  if (!ts.isIdentifier(binding) || binding.text === "JSON" || binding.text.startsWith("__host"))
    reject(binding, "Use a non-reserved identifier");
  return binding.text;
}
function requireString(binding) {
  if (binding.type?.kind !== ts.SyntaxKind.StringKeyword || binding.initializer === undefined)
    reject(binding, "Declare an initialized string local");
  return requireName(binding.name);
}
const [handler] = file.statements;
if (
  file.statements.length !== 1 ||
  !ts.isFunctionDeclaration(handler) ||
  !handler.body ||
  handler.parameters.length !== 2 ||
  handler.type?.getText(file) !== "Promise<string>" ||
  !handler.modifiers?.some((node) => node.kind === ts.SyntaxKind.AsyncKeyword)
)
  reject(file, "Expected one async function with the form (input, host) => Promise<string>");
const [input, host] = handler.parameters;
const inputName = requireName(input.name);
const hostName = requireName(host.name);
const hostType = host.type;
if (
  input.type?.kind !== ts.SyntaxKind.StringKeyword ||
  !hostType ||
  !ts.isFunctionTypeNode(hostType) ||
  hostType.parameters.length !== 1 ||
  hostType.parameters[0].type?.kind !== ts.SyntaxKind.StringKeyword ||
  hostType.type.getText(file) !== "Promise<string>" ||
  handler.parameters.some((parameter) => parameter.initializer || parameter.dotDotDotToken || parameter.questionToken)
)
  reject(handler, "The host function must take a string and return Promise<string>");

function checkExpression(node) {
  if (
    ts.isAwaitExpression(node) ||
    node.kind === ts.SyntaxKind.ThisKeyword ||
    (ts.isIdentifier(node) &&
      (node.text === hostName || node.text === "arguments" || node.text.startsWith("__host")))
  )
    reject(node, "The host function may only appear in the declared await");
  ts.forEachChild(node, checkExpression);
}

const lines = [...handler.body.statements];
const tail = lines.pop();
if (!tail || !ts.isReturnStatement(tail) || !tail.expression)
  reject(handler.body, "End the handler with a return expression");
checkExpression(tail.expression);
const bindings = [inputName];
const names = new Set([inputName, hostName]);
const prepare = [];
const finish = [];
let suspended;
let request;
for (const line of lines) {
  if (
    !ts.isVariableStatement(line) ||
    line.declarationList.declarations.length !== 1 ||
    !(line.declarationList.flags & ts.NodeFlags.Const)
  )
    reject(line, "Use a single const declaration per statement before the return");
  const [binding] = line.declarationList.declarations;
  const name = requireString(binding);
  if (names.has(name)) reject(binding, "Give each binding a unique name");
  names.add(name);
  const initial = binding.initializer;
  if (ts.isAwaitExpression(initial)) {
    const call = initial.expression;
    if (
      suspended !== undefined ||
      !ts.isCallExpression(call) ||
      !ts.isIdentifier(call.expression) ||
      call.expression.text !== hostName ||
      call.arguments.length !== 1 ||
      ts.isSpreadElement(call.arguments[0])
    )
      reject(initial, "Await exactly one call to the host function with a single string argument");
    suspended = name;
    request = call.arguments[0];
    checkExpression(request);
    continue;
  }
  checkExpression(initial);
  if (suspended === undefined) {
    bindings.push(name);
    prepare.push(line.getText(file));
  } else {
    finish.push(line.getText(file));
  }
}
if (suspended === undefined) reject(handler.body, "Declare one awaited host call");

const frame = bindings.map((name) => `${name}: string`).join("; ");
const generated = `type Frame = { ${frame} };
export function start(${inputName}: string): string {
  ${prepare.join("\n  ")}
  const __hostRequest: string = ${request.getText(file)};
  return JSON.stringify({ request: __hostRequest, frame: { ${bindings.join(", ")} } });
}
export function resume(__hostReply: string): string {
  const __hostDecoded = JSON.parse(__hostReply) as { frame: Frame; value: string };
  const { ${bindings.join(", ")} } = __hostDecoded.frame;
  const ${suspended}: string = __hostDecoded.value;
  ${finish.join("\n  ")}
  ${tail.getText(file)}
}
`;
const output = resolve(destination);
mkdirSync(output, { recursive: true });
writeFileSync(join(output, "generated.ts"), generated);
writeFileSync(
  join(output, "profile.json"),
  JSON.stringify({
    profile_format: 1,
    name: "host_await",
    entry: "generated.ts",
    emission: "llvm",
    abi: { prefix: "host_await_", init_symbol: "host_await_init", sink_register_symbol: "host_await_sink" },
    exports: ["start", "resume"].map((name) => ({
      export: name,
      symbol: `host_await_${name}`,
      params: ["string"],
      returns: "string",
    })),
  }),
);
