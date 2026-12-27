"""A file with many flat locals has to lower in one pass.

Adding a local used to find its index by scanning every local declared so far, so
N declarations cost N**2/2 name comparisons before any validation ran: 40,000
flat declarations took about 29 s on a development machine, and a larger valid
file would exhaust the lane's patience rather than its memory. The scope now
keeps the declaration count per name in a map, so the same file lowers in about
1 s. The budget below is deliberately loose, an order of magnitude above the
linear pass, so a loaded runner does not fail the test while the quadratic
version still does.
"""

from __future__ import annotations

import time
from typing import Any

from scriptc_py import compile_source

Json = dict[str, Any]

DECLARATIONS = 40_000
BUDGET_SECONDS = 8.0


def entry(envelope: Json) -> Json:
    for item in envelope["module"]["functions"]:
        if item["name"] == envelope["module"]["entry"]:
            return item
    raise AssertionError(f"entry {envelope['module']['entry']} not found")


def test_many_flat_locals_lower_within_the_budget() -> None:
    source = "".join(f"v{i}: int = {i}\n" for i in range(DECLARATIONS)) + "print(v0)\n"

    started = time.perf_counter()
    envelope = compile_source(source, "many-locals.py")
    elapsed = time.perf_counter() - started

    body = entry(envelope)["body"]
    assert len(body) == DECLARATIONS + 1
    locals_ = entry(envelope)["locals"]
    assert len(locals_) == DECLARATIONS
    assert locals_[0] == {
        "id": "v0.0",
        "name": "v0",
        "type": {"kind": "bigint"},
        "mutable": True,
    }
    assert locals_[-1]["id"] == f"v{DECLARATIONS - 1}.0"
    assert elapsed < BUDGET_SECONDS, (
        f"{DECLARATIONS} flat locals took {elapsed:.1f}s, over the {BUDGET_SECONDS:.1f}s budget: "
        "adding a local is scanning the locals declared so far again"
    )
