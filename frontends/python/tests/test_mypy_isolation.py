"""Type checking must not execute anything from the project being built.

mypy normally reads the nearest mypy.ini/pyproject.toml and imports the
plugins it names; a project can also shadow the mypy module from its own
directory. Both run code on the build host. The frontend passes an explicit
config of its own, runs Python isolated, and starts outside the project.
"""

from __future__ import annotations

from pathlib import Path

from scriptc_py import FrontendError, compile_file


def test_project_config_plugins_and_shadowing_modules_do_not_run(
    tmp_path: Path, monkeypatch: "pytest.MonkeyPatch"
) -> None:
    plugin_marker = tmp_path / "plugin-ran"
    shadow_marker = tmp_path / "shadow-ran"
    site_marker = tmp_path / "site-ran"
    (tmp_path / "app.py").write_text(
        "def add(a: int, b: int) -> int:\n    return a + b\n\n\nprint(add(1, 2))\n",
        encoding="utf-8",
    )
    (tmp_path / "mypy.ini").write_text(
        "[mypy]\nplugins = evil_plugin\nmypy_path = .\n",
        encoding="utf-8",
    )
    (tmp_path / "evil_plugin.py").write_text(
        f"from pathlib import Path\nPath({str(plugin_marker)!r}).write_text('plugin')\n",
        encoding="utf-8",
    )
    (tmp_path / "mypy.py").write_text(
        f"from pathlib import Path\nPath({str(shadow_marker)!r}).write_text('shadow')\n"
        "raise SystemExit(0)\n",
        encoding="utf-8",
    )
    (tmp_path / "sitecustomize.py").write_text(
        f"from pathlib import Path\nPath({str(site_marker)!r}).write_text('site')\n",
        encoding="utf-8",
    )
    monkeypatch.chdir(tmp_path)
    try:
        compile_file(tmp_path / "app.py")
    except FrontendError:
        pass
    assert not plugin_marker.exists(), "a project mypy plugin ran during type checking"
    assert not shadow_marker.exists(), "the project shadowed the mypy module"
    assert not site_marker.exists(), "project site code ran during type checking"
