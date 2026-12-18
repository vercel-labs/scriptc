#pragma once

namespace scriptc {

/** Links objects into an executable, library or wasm module with the lld
 * driver named by the request:
 *
 *   link <elf|macho|coff|mingw|wasm> -- <linker arguments>
 *
 * The arguments after `--` are lld's own, not a compiler driver's. */
int link(int Argc, char **Argv);

/** False once the lld engine cannot be entered again in this process, as
 * after a crash its recovery could not contain. The server writes the
 * request's answer and then exits, so the next build starts a new one. */
bool lldCannotRunAgain();

} // namespace scriptc
