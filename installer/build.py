"""Builds the install site: page, installers, package and pinned dependency list.

uv run python installer/build.py --url https://example.github.io/repo --out site
"""

from __future__ import annotations

import argparse
import hashlib
import shutil
import subprocess
import sys
import tomllib
import zipfile
from pathlib import Path

HERE = Path(__file__).parent
ROOT = HERE.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from playbook.site import build_browser_workspace  # noqa: E402

REPO = "https://github.com/punkrockquantum/Dinosaurs-Will-Die"
UV_VERSION = "0.14.0"
# From the release's published digests. Update together with UV_VERSION.
UV_SHA256 = {
    "uv-aarch64-apple-darwin.tar.gz": "9f29a3f22aff771cb5695eb5e3f77e359177e6d09ea0278b0aa3928ec6b63fb1",
    "uv-aarch64-pc-windows-msvc.zip": "8499027486706f43a068b484e8ff22cc2eafe84d9207da46de848832544ff404",
    "uv-aarch64-unknown-linux-gnu.tar.gz": "8c02faed8eca1fba99194a9ee56c4795ff78d894bb28559cc2898257d7a88fef",
    "uv-x86_64-apple-darwin.tar.gz": "07fdb9ee2c47f75a690aa112499a47795d16f4d4c6003e1fb039d129a7f75f45",
    "uv-x86_64-pc-windows-msvc.zip": "4599e5fcab7f4eb1c1524c2ead0a95f825971b5d32015cdc22477193b4b7e27f",
    "uv-x86_64-unknown-linux-gnu.tar.gz": "5ef099434875a9c9178db4c6d058b829f9b0619aaf9258ee38dec848acc216b9",
}


def _uv(*args: str) -> None:
    subprocess.run(["uv", *args], cwd=ROOT, check=True, stdout=subprocess.DEVNULL)  # noqa: S603, S607


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def build(url: str, out: Path) -> None:
    out = out.resolve()
    downloads = out / "download"
    shutil.rmtree(downloads, ignore_errors=True)
    downloads.mkdir(parents=True)
    _uv("build", "--wheel", "--out-dir", str(downloads))
    (downloads / ".gitignore").unlink(missing_ok=True)
    constraints = downloads / "constraints.txt"
    _uv(
        "export", "--locked", "--no-dev", "--no-emit-project", "--no-hashes", "--no-header", "--no-annotate",
        "--output-file", str(constraints),
    )  # fmt: skip
    [wheel] = downloads.glob("*.whl")
    values = {
        "__URL__": url.rstrip("/"),
        "__REPO__": REPO,
        "__VERSION__": tomllib.loads((ROOT / "pyproject.toml").read_text("utf-8"))["project"]["version"],
        "__UV_VERSION__": UV_VERSION,
        "__UV_URL__": f"https://github.com/astral-sh/uv/releases/download/{UV_VERSION}",
        "__WHEEL__": wheel.name,
        "__WHEEL_SHA__": _sha256(wheel),
        "__CONSTRAINTS_SHA__": _sha256(constraints),
        **{f"__SHA_{name}__": digest for name, digest in UV_SHA256.items()},
    }
    if (out / "app" / "index.html").exists():
        values["<!--APP-->"] = '<a href="app/">Open the shared dashboard</a> (work sign-in needed), '

    def filled(name: str) -> str:
        text = (HERE / name).read_text("utf-8")
        for key, value in values.items():
            text = text.replace(key, value)
        return text

    for name in ("index.html", "install.sh", "install.ps1", "Install-Playbook.cmd"):
        # Windows batch files need Windows line endings; the shell script must not have them.
        (out / name).write_text(filled(name), "utf-8", newline="\r\n" if name.endswith((".cmd", ".ps1")) else "\n")
    # A zip keeps the file executable, which a plain browser download does not.
    for system, suffix in (("Mac", ".command"), ("Linux", ".sh")):
        entry = zipfile.ZipInfo(f"Install Playbook{suffix}")
        entry.create_system = 3  # Unix, so the mode below is honoured even when built on Windows.
        entry.external_attr = 0o100755 << 16
        with zipfile.ZipFile(out / f"Install-Playbook-{system}.zip", "w") as archive:
            archive.writestr(entry, filled("install-playbook.sh"))
    build_browser_workspace(out / "demo")
    (out / ".nojekyll").touch()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", required=True, help="address the site will be served from")
    parser.add_argument("--out", type=Path, default=Path("site"))
    args = parser.parse_args()
    build(args.url, args.out)
