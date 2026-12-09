"""Typed Python frontend for scriptc.

`compile_file` type-checks a file with the pinned mypy and returns its
`scriptc-ir` envelope. The subset and its refusals are documented in the
package README; every refusal names the Python span.
"""

from __future__ import annotations

from .compiler import __version__, build, compile_file, compile_source, write_envelope
from .errors import FrontendError

__all__ = [
    "FrontendError",
    "__version__",
    "build",
    "compile_file",
    "compile_source",
    "write_envelope",
]
