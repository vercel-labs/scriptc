/* Prototype: link in-process with the ELF driver of the lld linked into this
 * helper. Arguments after "link-elf" are the ld.lld argv, argv[0] included. */
#include "lld/Common/Driver.h"

#include "llvm/ADT/SmallVector.h"
#include "llvm/Support/raw_ostream.h"

#include <cstdlib>

LLD_HAS_DRIVER(elf)

namespace scriptc {

int linkElf(int Argc, char **Argv) {
  // Prototype measurement seam: --repeat N links the same argument vector N
  // times in this process.
  int Repeat = 1;
  int First = 2;
  if (Argc >= 4 && llvm::StringRef(Argv[2]) == "--repeat") {
    Repeat = std::atoi(Argv[3]);
    First = 4;
  }
  llvm::SmallVector<const char *, 256> Args;
  for (int I = First; I < Argc; ++I)
    Args.push_back(Argv[I]);
  if (Args.empty()) {
    llvm::errs() << "link-elf requires the ld.lld argument vector\n";
    return 2;
  }
  int Code = 0;
  for (int I = 0; I < Repeat; ++I) {
    lld::Result Result =
        lld::lldMain(Args, llvm::outs(), llvm::errs(),
                     {{lld::Gnu, &lld::elf::link}});
    Code = Result.retCode;
    if (Code != 0)
      break;
  }
  return Code;
}

} // namespace scriptc
