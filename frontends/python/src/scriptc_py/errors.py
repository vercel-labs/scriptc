"""Diagnostics for the typed-Python subset.

Every refusal is a `FrontendError` carrying the Python source span. The CLI
reports it and exits 1; nothing lowers an unsupported construct silently.
"""

from __future__ import annotations


class FrontendError(Exception):
    """A source-level refusal with a Python line and column."""

    def __init__(self, path: str, line: int, column: int, message: str) -> None:
        super().__init__(message)
        self.path = path
        self.line = line
        self.column = column
        self.message = message

    def __str__(self) -> str:
        return f"{self.path}:{self.line}:{self.column}: {self.message}"
