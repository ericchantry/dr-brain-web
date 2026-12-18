"""Package the original DOS game files into game/drbrain.zip for js-dos.

Usage:  python tools/build_bundle.py "C:/path/to/the-island-of-dr-brain"

The game files are copied byte-for-byte. Only the DOSBox config under
.jsdos/ is added, so the browser runs the original SIERRA.EXE unmodified.
"""
import json
import sys
import zipfile
from pathlib import Path

# Installer files and the desktop ScummVM setup are not needed in the browser.
SKIP = {"INSTALL.EXE", "INSTALL.HLP", "INSTALL.SCR", "INSTALL.TXT", "PLAY DR BRAIN.BAT"}
SKIP_DIRS = {"SCUMMVM", ".JSDOS"}

DOSBOX_CONF = """\
[sdl]
autolock=false
fullscreen=false
output=surface

[dosbox]
machine=svga_s3
memsize=16

[render]
aspect=false

[cpu]
core=auto
cputype=auto
cycles=25000

[mixer]
nosound=false
rate=44100
blocksize=1024
prebuffer=25

[sblaster]
sbtype=sb16
sbbase=220
irq=7
dma=1
hdma=5
sbmixer=true
oplmode=auto
oplemu=default
oplrate=44100

[speaker]
pcspeaker=true

[dos]
xms=true
ems=true
umb=true

[autoexec]
echo off
mount c .
c:
sierra
"""


def main() -> None:
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    src = Path(sys.argv[1])
    if not (src / "SIERRA.EXE").exists():
        sys.exit(f"SIERRA.EXE not found in {src}")

    out = Path(__file__).resolve().parent.parent / "game" / "drbrain.zip"
    out.parent.mkdir(parents=True, exist_ok=True)

    count = 0
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for f in sorted(src.rglob("*")):
            rel = f.relative_to(src)
            if f.is_dir() or rel.parts[0].upper() in SKIP_DIRS or f.name.upper() in SKIP:
                continue
            z.write(f, rel.as_posix())
            count += 1
        z.writestr(".jsdos/dosbox.conf", DOSBOX_CONF)
        z.writestr(".jsdos/jsdos.json", json.dumps({"version": "8.5.4"}))

    print(f"Wrote {out} ({count} game files, {out.stat().st_size:,} bytes)")


if __name__ == "__main__":
    main()
