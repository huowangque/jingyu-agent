"""Package only reviewed source paths, statically linked binaries and notices."""
import argparse
import gzip
import hashlib
import io
import json
import os
import re
import subprocess
import tarfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
os.chdir(ROOT)
RELEASE = ROOT / "release"
args = argparse.ArgumentParser()
args.add_argument("--out", type=Path, default=ROOT / "deliverables")
# These options are used only when preparing a private trial for an individual
# Cloud computer. They contain no password, access token or private key.
args.add_argument("--cloud-id")
args.add_argument("--cloud-user")
args.add_argument("--host-public-key", type=Path)
opt = args.parse_args()
OUT = opt.out.resolve()
OUT.mkdir(parents=True, exist_ok=True)
STAMP = (2026, 1, 1, 0, 0, 0)


def run(*cmd):
    return subprocess.check_output(cmd, text=True).strip()


def license_file(directory):
    for path in sorted(directory.iterdir()):
        if path.is_file() and path.name.lower().startswith(("license", "licence", "copying")):
            return path
    raise FileNotFoundError(directory)


def notices():
    sections = ["鲸屿 1.1.3\nThird-party notices\n"]
    def append(package, path):
        sections.append("\n" + "=" * 72 + "\n" + package + "\n\n" +
                        path.read_text(encoding="utf8", errors="replace").strip() + "\n")
    append("Awesome Agent MCP directory", Path("internal/agentmcp/NOTICE.txt"))
    append("Go runtime and standard library", Path(run("go", "env", "GOROOT")) / "LICENSE")
    for line in run("go", "list", "-m", "-f", "{{if not .Main}}{{if .Dir}}{{.Path}} {{.Version}} {{.Dir}}{{end}}{{end}}", "all").splitlines():
        if not line.strip():
            continue
        name, version, directory = line.split(" ", 2)
        root = Path(directory)
        append(name + " " + version, license_file(root))
        if name == "github.com/jchv/go-webview2":
            append("Microsoft WebView2 SDK and loader", root / "webviewloader/sdk/LICENSE.txt")
    npm = json.loads(Path("package-lock.json").read_text())["packages"]
    for path, meta in sorted(npm.items()):
        if path and not meta.get("dev") and not meta.get("optional"):
            append(path.split("node_modules/")[-1] + " " + meta["version"], license_file(Path(path)))
    return "".join(sections).encode("utf8")


def windows_text(s):
    return s.replace("\r\n", "\n").replace("\n", "\r\n").encode("utf-8-sig")


def extra_windows():
    if not any((opt.cloud_id, opt.cloud_user, opt.host_public_key)):
        return {}
    if not (re.fullmatch(r"[A-Za-z0-9_-]{8,180}", opt.cloud_id or "") and
            re.fullmatch(r"[a-z][a-z0-9_-]{0,30}", opt.cloud_user or "") and opt.host_public_key):
        raise ValueError("Provide a verified Cloud user, environment ID and public key together")
    key = opt.host_public_key.read_text().strip().split()
    if len(key) < 2 or key[0] != "ssh-ed25519" or not re.fullmatch(r"[A-Za-z0-9+/]+=*", key[1]):
        raise ValueError("Expected an ED25519 public host key")
    public = "xiaojing-cloud " + " ".join(key[:2]) + "\n"
    # On Windows cmd expands %%n to a literal %n, which passes the original
    # (case-sensitive) host name to the Codex tunnel through OpenSSH.
    script = Path("deploy/cloud-tunnel.cmd.in").read_text("ascii")
    script = script.replace("__CLOUD_ID__", opt.cloud_id).replace("__CLOUD_USER__", opt.cloud_user)
    return {
        "cloud_known_hosts": public.encode("ascii"),
        "连接云试用.cmd": script.replace("\n", "\r\n").encode("ascii"),
    }


def source_paths():
    explicit = [".gitignore", ".prettierrc.json", "README.md", "docs/Quickstart.pdf", "go.mod", "go.sum", "index.html",
                "package.json", "package-lock.json", "tsconfig.json", "vite.config.ts",
                "build/icon.png", "build/desktop.ps1", "internal/agentmcp/catalog.json", "internal/agentmcp/NOTICE.txt", "internal/domestic/stations.tsv", "internal/domestic/areas.tsv"]
    for name in explicit:
        yield Path(name)
    yield from sorted(ROOT.glob("*.go"))
    filters = {"src": (".ts", ".tsx", ".css"), "internal": (".go",),
               "docs": (".md", ".txt"), "deploy": (".service", ".example", ".in", ".md", ".sh"),
               "scripts": (".py", ".sh", ".mjs", ".ps1"), "tests": (".ts", ".cjs", ".ps1", ".py"),
               "public": (".svg", ".webp")}
    for directory, exts in filters.items():
        for p in sorted(Path(directory).rglob("*")):
            if p.is_file() and p.suffix in exts and not p.is_symlink():
                yield p


def zip_archive(dest, files):
    with zipfile.ZipFile(dest, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=8) as z:
        for name, data in sorted(files.items()):
            info = zipfile.ZipInfo(name, STAMP)
            info.create_system = 3
            mode = 0o755 if name.endswith((".exe", ".sh")) else 0o644
            info.external_attr = (0o100000 | mode) << 16
            z.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=8)
    with zipfile.ZipFile(dest) as z:
        assert set(z.namelist()) == set(files) and z.testzip() is None


def tar_archive(dest, files):
    with gzip.GzipFile(dest, "wb", mtime=0, compresslevel=8) as gz, tarfile.open(fileobj=gz, mode="w") as t:
        for name, data in sorted(files.items()):
            info = tarfile.TarInfo("xiaojing/" + name)
            info.mode = 0o755 if name == "xiaojing" or name.endswith(".sh") else 0o644
            info.size = len(data)
            t.addfile(info, io.BytesIO(data))
    with tarfile.open(dest, "r:gz") as t:
        for name, data in files.items():
            assert t.extractfile("xiaojing/" + name).read() == data


def bundle(name, files):
    temp = OUT / (name + ".packing")
    try:
        (zip_archive if name.endswith(".zip") else tar_archive)(temp, files)
        hashes[name] = hashlib.sha256(temp.read_bytes()).hexdigest()
        temp.replace(OUT / name)
        print(name, (OUT / name).stat().st_size)
    finally:
        temp.unlink(missing_ok=True)


hashes = {}
license_data = notices()
quickstart = Path("docs/Quickstart.pdf").read_bytes()
assert quickstart.startswith(b"%PDF-")
pdf = OUT / "XiaoJing-Guide.pdf"
pdf.with_suffix(".tmp").write_bytes(quickstart)
pdf.with_suffix(".tmp").replace(pdf)
hashes[pdf.name] = hashlib.sha256(quickstart).hexdigest()
extras = extra_windows()
guide = Path("docs/Windows.md").read_text()
if extras:
    guide += "\n\n" + Path("docs/Cloud.md").read_text()
for arch, label in (("amd64", "x64"), ("arm64", "ARM64")):
    bundle("XiaoJing-Windows-" + label + ".zip", {
        "XiaoJing.exe": (RELEASE / ("XiaoJing-" + arch + ".exe")).read_bytes(),
        "开始使用.txt": windows_text(guide),
        "工作空间图解.pdf": quickstart,
        "助理团队与工作空间.txt": windows_text(Path("docs/Company.md").read_text()),
        "服务接入说明.txt": windows_text(Path("docs/Integrations.md").read_text()),
        "THIRD-PARTY-NOTICES.txt": license_data,
        **extras,
    })
    bundle("XiaoJing-Linux-" + label + ".tar.gz", {
        "xiaojing": (RELEASE / ("xiaojing-" + arch)).read_bytes(),
        "README.md": Path("docs/Linux.md").read_bytes(),
        "Quickstart.pdf": quickstart,
        "Company.md": Path("docs/Company.md").read_bytes(),
        "Integrations.md": Path("docs/Integrations.md").read_bytes(),
        "THIRD-PARTY-NOTICES.txt": license_data,
        "deploy/xiaojing.service": Path("deploy/xiaojing.service").read_bytes(),
        "deploy/Caddyfile.example": Path("deploy/Caddyfile.example").read_bytes(),
        "deploy/install.sh": Path("deploy/install.sh").read_bytes(),
    })
source = {p.resolve().relative_to(ROOT).as_posix(): p.read_bytes() for p in source_paths()}
source["THIRD-PARTY-NOTICES.txt"] = license_data
bundle("XiaoJing-Source.zip", source)
digest = OUT / "SHA256SUMS.txt"
digest.with_suffix(".tmp").write_text("".join(f"{v}  {k}\n" for k, v in sorted(hashes.items())), encoding="ascii")
digest.with_suffix(".tmp").replace(digest)
