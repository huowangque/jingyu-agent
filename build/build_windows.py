"""Build standalone Windows desktop bundle, Portable ZIP, optional Inno Setup installer, and SHA256SUMS."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BUILD_DIR = ROOT / "build"
RELEASE_DIR = ROOT / "release"
DIST_DIR = ROOT / "dist"


def read_version() -> str:
    pkg = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))
    return str(pkg.get("version") or "2.0.0").strip()


def make_ico(src_png: Path, dst_ico: Path) -> None:
    from PIL import Image

    img = Image.open(src_png).convert("RGBA")
    sizes = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
    img.save(dst_ico, format="ICO", sizes=sizes)


def find_iscc() -> str | None:
    found = shutil.which("iscc") or shutil.which("ISCC")
    if found:
        return found
    candidates = [
        Path(r"C:\Program Files (x86)\Inno Setup 6\ISCC.exe"),
        Path(r"C:\Program Files\Inno Setup 6\ISCC.exe"),
        Path.home() / r"AppData\Local\Programs\Inno Setup 6\ISCC.exe",
    ]
    for p in candidates:
        if p.is_file():
            return str(p)
    return None


def zip_dir(src_dir: Path, dst_zip: Path) -> None:
    if dst_zip.exists():
        dst_zip.unlink()
    with zipfile.ZipFile(dst_zip, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for path in sorted(src_dir.rglob("*")):
            if path.is_file():
                arcname = Path(src_dir.name) / path.relative_to(src_dir)
                zf.write(path, arcname.as_posix())


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fp:
        for chunk in iter(lambda: fp.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def smoke_test_exe(exe_path: Path) -> None:
    """Verify frozen binary starts cleanly and serves both backend API and compiled React SPA."""
    import socket
    import tempfile
    import time

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        port = int(s.getsockname()[1])

    with tempfile.TemporaryDirectory() as tmp:
        proc = subprocess.Popen(
            [str(exe_path), "--mode", "server", "--no-auth", "--host", "127.0.0.1", "--port", str(port), "--data", tmp],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        base = f"http://127.0.0.1:{port}"
        try:
            deadline = time.monotonic() + 25.0
            ready = False
            while time.monotonic() < deadline:
                if proc.poll() is not None:
                    out, err = proc.communicate(timeout=3)
                    raise RuntimeError(
                        f"Frozen exe exited prematurely ({proc.returncode}):\n"
                        f"{out.decode('utf-8', 'ignore')}\n{err.decode('utf-8', 'ignore')}"
                    )
                try:
                    with urllib.request.urlopen(base + "/healthz", timeout=1.5) as r:
                        if r.status == 200:
                            ready = True
                            break
                except Exception:
                    time.sleep(0.25)
            if not ready:
                raise RuntimeError("Frozen exe did not become healthy within 25s")

            for endpoint in ("/healthz", "/api/bootstrap", "/api/state", "/"):
                with urllib.request.urlopen(base + endpoint, timeout=5.0) as r:
                    body = r.read().decode("utf-8", "ignore")
                    if r.status != 200:
                        raise RuntimeError(f"Smoke check failed for {endpoint}: HTTP {r.status}")
                    if endpoint == "/" and '<div id="root">' not in body:
                        raise RuntimeError("Root index.html missing React root mount")
            print(f"SMOKE_TEST_PASS: {exe_path} (port {port})")
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=5.0)
            except Exception:
                proc.kill()


def main() -> None:
    parser = argparse.ArgumentParser(description="Build OmniCore Windows packages")
    parser.add_argument("--version", default="")
    parser.add_argument("--skip-frontend", action="store_true")
    parser.add_argument("--skip-smoke", action="store_true")
    args = parser.parse_args()

    version = (args.version or read_version()).lstrip("v")
    RELEASE_DIR.mkdir(parents=True, exist_ok=True)

    if not args.skip_frontend or not (DIST_DIR / "index.html").is_file():
        npm_cmd = "npm.cmd" if os.name == "nt" else "npm"
        subprocess.run([npm_cmd, "run", "build"], cwd=str(ROOT), check=True)

    ico_path = BUILD_DIR / "icon.ico"
    make_ico(BUILD_DIR / "icon.png", ico_path)

    work_path = RELEASE_DIR / "_pyi_work"
    spec_path = RELEASE_DIR / "_pyi_spec"
    bundle_dir = RELEASE_DIR / "OmniCore"
    for d in (work_path, spec_path, bundle_dir):
        if d.exists():
            shutil.rmtree(d)

    sep = ";" if os.name == "nt" else ":"
    datas = [
        (DIST_DIR, "dist"),
        (BUILD_DIR / "icon.png", "build"),
        (BUILD_DIR / "desktop.ps1", "build"),
        (ROOT / "backend" / "tools" / "mcp_catalog.json", "backend/tools"),
    ]
    hidden_imports = [
        "uvicorn.logging",
        "uvicorn.loops",
        "uvicorn.loops.auto",
        "uvicorn.protocols",
        "uvicorn.protocols.http",
        "uvicorn.protocols.http.auto",
        "uvicorn.protocols.http.h11_impl",
        "uvicorn.protocols.websockets",
        "uvicorn.protocols.websockets.auto",
        "uvicorn.protocols.websockets.websockets_impl",
        "uvicorn.lifespan",
        "uvicorn.lifespan.on",
        "aiosqlite",
        "sqlite3",
        "tzdata",
        "websockets",
        "paramiko",
        "cryptography",
        "fitz",
        "docx",
        "bs4",
        "lxml",
        "pystray._win32",
        "PIL._tkinter_finder",
        "webview",
        "webview.platforms.edgechromium",
        "webview.platforms.winforms",
    ]
    collect_submodules = [
        "backend",
        "langgraph",
        "langchain_core",
        "langchain_openai",
        "langchain_anthropic",
        "mcp.client",
        "mcp.shared",
        "mcp.types",
        "pydantic",
        "httpx",
        "anyio",
        "starlette",
        "fastapi",
    ]
    collect_data = [
        "tzdata",
        "certifi",
        "webview",
        "docx",
    ]
    excludes = [
        "mcp.cli",
        "pkg_resources",
        "setuptools",
        "distutils",
        "pytest",
        "playwright",
        "torch",
        "torchvision",
        "torchaudio",
        "transformers",
        "sentence_transformers",
        "huggingface_hub",
        "hf_xet",
        "datasets",
        "pyarrow",
        "fsspec",
        "scipy",
        "sklearn",
        "cv2",
        "matplotlib",
        "pandas",
        "openpyxl",
        "botocore",
        "boto3",
        "grpc",
        "sympy",
        "nltk",
        "spacy",
        "IPython",
        "jupyter",
        "notebook",
        "PyQt5",
        "PyQt6",
        "PySide6",
        "wx",
    ]

    pyi_cmd = [
        sys.executable,
        "-m",
        "PyInstaller",
        "--noconfirm",
        "--clean",
        "--onedir",
        "--noconsole",
        "--name",
        "OmniCore",
        "--icon",
        str(ico_path),
        "--distpath",
        str(RELEASE_DIR),
        "--workpath",
        str(work_path),
        "--specpath",
        str(spec_path),
    ]
    for src, dst in datas:
        pyi_cmd.extend(["--add-data", f"{src}{sep}{dst}"])
    for mod in hidden_imports:
        pyi_cmd.extend(["--hidden-import", mod])
    for pkg in collect_submodules:
        pyi_cmd.extend(["--collect-submodules", pkg])
    for pkg in collect_data:
        pyi_cmd.extend(["--collect-data", pkg])
    for mod in excludes:
        pyi_cmd.extend(["--exclude-module", mod])
    pyi_cmd.append(str(ROOT / "run.py"))

    print("Building standalone OmniCore.exe via PyInstaller...")
    subprocess.run(pyi_cmd, cwd=str(ROOT), check=True)

    exe_path = bundle_dir / "OmniCore.exe"
    if not exe_path.is_file():
        raise FileNotFoundError(f"Expected built executable at {exe_path}")

    if not args.skip_smoke:
        smoke_test_exe(exe_path)

    artifacts: list[Path] = []
    portable_zip = RELEASE_DIR / f"OmniCore-Agent-v{version}-Windows-x64-Portable.zip"
    print(f"Creating Portable ZIP: {portable_zip.name}")
    zip_dir(bundle_dir, portable_zip)
    artifacts.append(portable_zip)

    iscc = find_iscc()
    if iscc:
        print(f"Compiling Windows Installer via Inno Setup ({iscc})...")
        subprocess.run(
            [iscc, f"/DAppVersion={version}", str(BUILD_DIR / "installer.iss")],
            cwd=str(BUILD_DIR),
            check=True,
        )
        setup_exe = RELEASE_DIR / f"OmniCore-Agent-v{version}-Windows-x64-Setup.exe"
        if setup_exe.is_file():
            artifacts.append(setup_exe)
    else:
        print("NOTE: Inno Setup (ISCC.exe) not found locally; skipped Setup.exe (built in GitHub Actions).")

    sums_path = RELEASE_DIR / "SHA256SUMS.txt"
    lines = [f"{sha256_file(p)}  {p.name}" for p in artifacts]
    sums_path.write_text("\n".join(lines) + "\n", encoding="utf-8")

    for p in artifacts:
        print(f"ARTIFACT={p} SIZE={p.stat().st_size}")
    print(f"CHECKSUMS={sums_path}")


if __name__ == "__main__":
    main()
