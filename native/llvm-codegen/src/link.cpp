#include "link.h"

#include "diagnostics.h"

#include "lld/Common/Driver.h"
#include "llvm/ADT/ArrayRef.h"
#include "llvm/ADT/SmallVector.h"
#include "llvm/ADT/StringRef.h"
#include "llvm/ADT/StringSwitch.h"
#include "llvm/Support/raw_ostream.h"

#include <optional>
#include <string>
#include <vector>

using namespace llvm;

// The drivers this helper links. CMake selects the ones the host can link
// for scriptc; lldMain picks one by flavor and reports a link failure through
// its return code rather than exiting the process, so a server build can
// answer with the error and link the next request.
#ifdef SCRIPTC_LLD_ELF
LLD_HAS_DRIVER(elf)
#endif
#ifdef SCRIPTC_LLD_MACHO
LLD_HAS_DRIVER(macho)
#endif
#ifdef SCRIPTC_LLD_COFF
LLD_HAS_DRIVER(coff)
#endif
#ifdef SCRIPTC_LLD_MINGW
LLD_HAS_DRIVER(mingw)
#endif
#ifdef SCRIPTC_LLD_WASM
LLD_HAS_DRIVER(wasm)
#endif

namespace {

/** The flavor name a request asks for, as the single argument between `link`
 * and `--`. */
std::optional<lld::Flavor> requestedFlavor(StringRef Name) {
  return StringSwitch<std::optional<lld::Flavor>>(Name)
      .Case("elf", lld::Flavor::Gnu)
      .Case("macho", lld::Flavor::Darwin)
      .Case("coff", lld::Flavor::WinLink)
      .Case("mingw", lld::Flavor::MinGW)
      .Case("wasm", lld::Flavor::Wasm)
      .Default(std::nullopt);
}

/** Whether this helper build links `Flavor` in. */
bool haveFlavor(lld::Flavor Flavor) {
  switch (Flavor) {
#ifdef SCRIPTC_LLD_ELF
  case lld::Flavor::Gnu:
#endif
#ifdef SCRIPTC_LLD_MACHO
  case lld::Flavor::Darwin:
#endif
#ifdef SCRIPTC_LLD_COFF
  case lld::Flavor::WinLink:
#endif
#ifdef SCRIPTC_LLD_MINGW
  case lld::Flavor::MinGW:
#endif
#ifdef SCRIPTC_LLD_WASM
  case lld::Flavor::Wasm:
#endif
    return true;
  default:
    return false;
  }
}

constexpr lld::DriverDef AllDrivers[] = {
#ifdef SCRIPTC_LLD_COFF
    {lld::Flavor::WinLink, &lld::coff::link},
#endif
#ifdef SCRIPTC_LLD_ELF
    {lld::Flavor::Gnu, &lld::elf::link},
#endif
#ifdef SCRIPTC_LLD_MINGW
    {lld::Flavor::MinGW, &lld::mingw::link},
#endif
#ifdef SCRIPTC_LLD_MACHO
    {lld::Flavor::Darwin, &lld::macho::link},
#endif
#ifdef SCRIPTC_LLD_WASM
    {lld::Flavor::Wasm, &lld::wasm::link},
#endif
};

bool CannotRunAgain = false;

} // namespace

bool scriptc::lldCannotRunAgain() { return CannotRunAgain; }

int scriptc::link(int Argc, char **Argv) {
  if (Argc < 5 || StringRef(Argv[3]) != "--")
    return reportError("usage",
                       "link requires <elf|macho|coff|mingw|wasm> -- <linker arguments>");
  std::optional<lld::Flavor> Flavor = requestedFlavor(StringRef(Argv[2]));
  if (!Flavor)
    return reportError("usage",
                       "link requires <elf|macho|coff|mingw|wasm> -- <linker arguments>");
  if (!haveFlavor(*Flavor))
    return reportError(
        "unsupported_linker",
        "this helper build has no driver for that link flavor; install the scriptc "
        "package for this host");

  // lldMain reads the flavor from `-flavor` or the program name. Name the
  // program after the driver the request selects so diagnostics that print
  // it name the same driver the caller chose. MinGW shares the GNU driver
  // and is selected by its PE target, which the request's own `-m` argument
  // would have to carry; insert the target the compiler links for.
  SmallVector<const char *, 256> Args;
  Args.push_back("ld.lld");
  Args.push_back("-flavor");
  switch (*Flavor) {
  case lld::Flavor::Gnu:
    Args.push_back("gnu");
    break;
  case lld::Flavor::Darwin:
    Args.push_back("darwin");
    break;
  case lld::Flavor::WinLink:
    Args.push_back("link");
    break;
  case lld::Flavor::MinGW:
    Args.push_back("gnu");
    Args.push_back("-m");
    Args.push_back("i386pep");
    break;
  case lld::Flavor::Wasm:
    Args.push_back("wasm");
    break;
  default:
    return reportError("usage", "unsupported link flavor");
  }
  for (int Index = 4; Index < Argc; ++Index) Args.push_back(Argv[Index]);

  lld::Result Result = lld::lldMain(Args, outs(), errs(), AllDrivers);
  if (!Result.canRunAgain) CannotRunAgain = true;
  outs().flush();
  errs().flush();
  return Result.retCode;
}
