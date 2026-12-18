// A package whose internal class heritage reads an esbuild getter-table
// export through a require binding (the @vercel/drives api-client shape):
// api-client installs its table by naming it, tcm-client through
// __toCommonJS, and both extend BaseClient from a sibling getter-table
// module.
import { APIClient, TcmClient } from "gtheritage";

console.log(new APIClient().hello());
console.log(new TcmClient().hello());
