import hashlib
import importlib.util
import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).parents[1]


@pytest.fixture(scope="module")
def site(tmp_path_factory):
    if not shutil.which("uv"):
        pytest.skip("uv is not installed")
    spec = importlib.util.spec_from_file_location("installer_build", ROOT / "installer" / "build.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    out = tmp_path_factory.mktemp("site")
    module.build("https://example.test/repo/", out)
    return out


def test_every_placeholder_is_filled(site):
    for name in ("index.html", "install.sh", "install.ps1", "Install-Playbook.cmd"):
        text = (site / name).read_text("utf-8")
        assert not re.search(r"__[A-Z]+[A-Za-z0-9_.-]*__", text), name
        assert "https://example.test/repo" in text


def test_installers_pin_the_files_that_are_published(site):
    for file in (site / "download").iterdir():
        digest = hashlib.sha256(file.read_bytes()).hexdigest()
        assert digest in (site / "install.sh").read_text("utf-8"), file.name
        assert digest in (site / "install.ps1").read_text("utf-8"), file.name


def test_script_formats(site):
    subprocess.run(["sh", "-n", str(site / "install.sh")], check=True)
    assert b"\r" not in (site / "install.sh").read_bytes()
    assert b"\r\n" in (site / "Install-Playbook.cmd").read_bytes()
