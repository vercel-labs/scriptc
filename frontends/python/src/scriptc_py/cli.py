"""`scriptc-py`: the typed Python frontend's command line."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from . import compiler
from .errors import FrontendError


def parser() -> argparse.ArgumentParser:
    argument_parser = argparse.ArgumentParser(
        prog="scriptc-py",
        description="Compile a typed Python file to a native binary through scriptc IR.",
    )
    subcommands = argument_parser.add_subparsers(dest="command", required=True)
    build = subcommands.add_parser("build", help="lower a file and link a native binary")
    build.add_argument("source", help="the typed Python source file")
    build.add_argument("-o", "--out", required=True, help="where the binary lands")
    build.add_argument("--scriptc", help="the scriptc command (default: $SCRIPTC or PATH)")
    build.add_argument("--emit-ir", help="also write the scriptc-ir envelope here")
    build.add_argument(
        "--check",
        action="store_true",
        help="type-check and lower only; write no binary",
    )
    return argument_parser


def main(argv: list[str] | None = None) -> int:
    args = parser().parse_args(argv)
    try:
        envelope = compiler.compile_file(args.source)
        if args.emit_ir:
            compiler.write_envelope(envelope, args.emit_ir)
        if args.check:
            return 0
        compiler.build(envelope, args.out, args.scriptc)
        return 0
    except FrontendError as error:
        print(error, file=sys.stderr)
        return 1
    except SyntaxError as error:
        path = error.filename or args.source
        line = error.lineno or 1
        column = error.offset or 1
        print(f"{path}:{line}:{column}: {error.msg}", file=sys.stderr)
        return 1
    except OSError as error:
        print(f"scriptc-py: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
