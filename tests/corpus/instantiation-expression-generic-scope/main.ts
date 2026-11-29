// An instantiation expression whose type arguments are the enclosing
// class's own type parameters (`generateText<TOOLS, CONTEXT, OUTPUT>`,
// the shape @ai-sdk workflow agents use): the binding holds the erased
// function value and the call converts its result to the pinned signature.
import { generateText } from "./gen.ts";

export class Agent<TOOLS, CONTEXT, OUTPUT> {
  async call(x: TOOLS): Promise<OUTPUT> {
    const generate = generateText<TOOLS, CONTEXT, OUTPUT>;
    return (await generate(x)) as OUTPUT;
  }
}

new Agent<string, number, string>().call("x").then((v) => console.log(typeof v));
