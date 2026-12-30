import hashlib
import importlib.util
import json
import re
import shutil
import subprocess
import zipfile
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
        if name != "index.html":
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


@pytest.mark.parametrize(("system", "suffix"), [("Mac", ".command"), ("Linux", ".sh")])
def test_double_click_installers(site, system, suffix):
    with zipfile.ZipFile(site / f"Install-Playbook-{system}.zip") as archive:
        [entry] = archive.infolist()
        text = archive.read(entry).decode()
    assert entry.filename == f"Install Playbook{suffix}"
    assert entry.create_system == 3
    assert entry.external_attr >> 16 == 0o100755
    assert '"https://example.test/repo/install.sh"' in text
    assert "\r" not in text


def test_page_needs_no_terminal(site):
    page = (site / "index.html").read_text("utf-8")
    assert "curl" not in page
    assert 'href="demo/"' in page
    assert (site / "demo" / "index.html").is_file()
    config = json.loads((site / "demo" / "connected" / "config.json").read_text("utf-8"))
    assert config["mode"] == "browser" and len(config["sample"]["records"]) == 3
    for name in re.findall(r'href="([^":]+)" download', page):
        assert (site / name).is_file()
