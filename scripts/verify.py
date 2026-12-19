"""Check release hashes, archive layouts and native targets without running the binaries."""
import argparse
import hashlib
import json
import struct
import tarfile
import zipfile
from pathlib import Path, PurePosixPath

args = argparse.ArgumentParser()
args.add_argument("directory", nargs="?", type=Path, default=Path("deliverables"))
out = args.parse_args().directory


def check(value, what):
    if not value:
        raise ValueError(what)


def safe_path(path):
    parts = PurePosixPath(path).parts
    return (not path.startswith("/") and "\\" not in path and
            all(p not in {"..", ".git", ".local", "node_modules", ".env", "access.token",
                          "model.wrap", "data", "dist", "release"} for p in parts)
            and not path.lower().endswith((".pem", ".key", ".db", ".pfx", ".log", ".syso")))


def pe(blob, target):
    check(blob.startswith(b"MZ"), "DOS header")
    offset = struct.unpack_from("<I", blob, 0x3C)[0]
    check(blob[offset:offset + 4] == b"PE\0\0", "Windows PE")
    check(struct.unpack_from("<H", blob, offset + 4)[0] == target, "PE machine")
    check(struct.unpack_from("<H", blob, offset + 24)[0] == 0x20b, "PE32+")
    check(struct.unpack_from("<H", blob, offset + 24 + 68)[0] == 2, "Windows GUI")


def elf(blob, target):
    check(blob.startswith(b"\x7fELF\x02\x01"), "ELF 64-bit little endian")
    check(struct.unpack_from("<H", blob, 18)[0] == target, "ELF machine")


source = "XiaoJing-Source.zip"
guide = (out / "XiaoJing-Guide.pdf").read_bytes()
check(guide.startswith(b"%PDF-"),"Guide PDF")
wanted = {source,"XiaoJing-Guide.pdf"} | {f"XiaoJing-{os}-{arch}.{ext}" for arch in ("x64", "ARM64")
                     for os, ext in (("Windows", "zip"), ("Linux", "tar.gz"))}
lines = (out / "SHA256SUMS.txt").read_text("ascii").splitlines()
pairs = [line.split("  ") for line in lines]
check(len(lines) == len(wanted) and {name for _, name in pairs} == wanted, "release manifest")
for digest, name in pairs:
    check(hashlib.sha256((out / name).read_bytes()).hexdigest() == digest, name)

with zipfile.ZipFile(out / source) as z:
    check(z.testzip() is None and all(safe_path(s) for s in z.namelist()), "source paths or CRC")
    check(len(set(z.namelist())) == len(z.namelist()), "duplicate source paths")
    for name in ["scripts/build.sh", "scripts/verify.py", "src/Spaces.tsx", "internal/assistant/scope.go",
                 "internal/agentmcp/catalog.json", "internal/agentmcp/NOTICE.txt", "public/logo.svg",
                 "internal/domestic/stations.tsv", "internal/domestic/areas.tsv", "public/whale.webp",
                 "docs/Company.md", "docs/Integrations.md", "THIRD-PARTY-NOTICES.txt"]:
        check(z.getinfo(name).file_size, name)
    check(guide == z.read("docs/Quickstart.pdf"),"source guide")
    version = json.loads(z.read("package.json"))["version"]
    check(json.loads(z.read("package-lock.json"))["version"] == version, "npm version")
    check(version.encode() in z.read("internal/assistant/store.go"), "Go version")
    print(f"Source {version} / {len(z.namelist())} files")

for arch, machine, target in [("x64", 0x8664, 62), ("ARM64", 0xaa64, 183)]:
    with zipfile.ZipFile(out / f"XiaoJing-Windows-{arch}.zip") as z:
        names = set(z.namelist())
        check(len(names) == len(z.namelist()) and z.testzip() is None, "Windows archive")
        basic = {"XiaoJing.exe", "THIRD-PARTY-NOTICES.txt", "开始使用.txt",
                 "助理团队与工作空间.txt", "服务接入说明.txt", "工作空间图解.pdf"}
        check(names in (basic, basic | {"cloud_known_hosts", "连接云试用.cmd"}), "Windows bundle")
        check(version in z.read("开始使用.txt").decode("utf-8-sig"), "Windows guide version")
        check(guide == z.read("工作空间图解.pdf"),"Windows guide")
        pe(z.read("XiaoJing.exe"), machine)
    with tarfile.open(out / f"XiaoJing-Linux-{arch}.tar.gz") as t:
        check(all(m.isfile() and safe_path(m.name) for m in t), "Linux paths")
        for path in ["README.md", "Company.md", "Integrations.md", "THIRD-PARTY-NOTICES.txt",
                     "deploy/xiaojing.service", "deploy/Caddyfile.example", "deploy/install.sh", "xiaojing"]:
            info = t.getmember("xiaojing/" + path)
            check(info.size and (not path.endswith((".sh", "xiaojing")) or info.mode & 0o111),
                  f"Linux {path}")
        check(version.encode() in t.extractfile("xiaojing/README.md").read(), "Linux guide version")
        check(guide == t.extractfile("xiaojing/Quickstart.pdf").read(),"Linux guide")
        elf(t.extractfile("xiaojing/xiaojing").read(), target)
    print(arch, "Windows GUI and Linux verified")
print("All six SHA-256 checksums verified")

