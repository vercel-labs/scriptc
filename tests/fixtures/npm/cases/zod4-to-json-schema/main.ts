import { z } from "zod";

console.log(JSON.stringify(z.object({ a: z.string() }).toJSONSchema()));
