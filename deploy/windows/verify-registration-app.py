"""Read a Windows registration EXE's PE header and embedded Full package."""
import argparse
import hashlib
import struct
from pathlib import Path


def verify(executable: Path, package: Path, expected: str) -> None:
    data = executable.read_bytes()
    image = memoryview(data)
    (pe,) = struct.unpack_from("<I", data, 60)
    magic, machine, count = struct.unpack_from("<4sHH", data, pe)
    opt = pe + 24
    if (data[:2] != b"MZ" or magic != b"PE\0\0" or machine != 0x8664 or
            struct.unpack_from("<H", data, opt)[0] != 0x20b or
            struct.unpack_from("<H", data, opt + 68)[0] != 2):
        raise ValueError("Expected an x64 Windows GUI executable")
    sections = opt + struct.unpack_from("<H", data, pe + 20)[0]

    def locate(rva: int, length: int) -> int:
        for i in range(count):
            base, size, file_offset = struct.unpack_from("<III", data, sections + 40 * i + 12)
            relative = rva - base
            if 0 <= relative and relative + length <= size and file_offset + relative + length <= len(data):
                return file_offset + relative
        raise ValueError("Invalid executable section")

    clr_rva, clr_size = struct.unpack_from("<II", data, opt + 112 + 14 * 8)
    if clr_size < 72:
        raise ValueError("Missing managed executable header")
    clr = locate(clr_rva, clr_size)
    resource_rva, resource_size = struct.unpack_from("<II", data, clr + 24)
    cursor = locate(resource_rva, resource_size)
    end = cursor + resource_size
    start = cursor
    full_size = package.stat().st_size
    with package.open("rb") as source:
        digest = hashlib.sha256()
        for block in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(block)
    if digest.hexdigest() != expected.lower():
        raise ValueError("Full package SHA-256 mismatch")
    matches = 0
    while cursor + 4 <= end:
        length = struct.unpack_from("<I", data, cursor)[0]
        first = cursor + 4
        last = first + length
        if not length or last > end:
            raise ValueError("Invalid managed resource")
        if length == full_size and hashlib.sha256(image[first:last]).hexdigest() == expected.lower():
            matches += 1
        cursor = start + ((last - start + 7) // 8) * 8
    if matches != 1:
        raise ValueError("Expected exactly one unmodified embedded Full ZIP")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("executable", type=Path)
    parser.add_argument("package", type=Path)
    parser.add_argument("sha256")
    args = parser.parse_args()
    verify(args.executable, args.package, args.sha256)
    print("REGISTRATION_EXE_VERIFICATION=ok")
