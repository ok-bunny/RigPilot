"""Build one standard gzip stream with independently reusable DEFLATE ranges.

Only the private build directory needs the range map. Output verification
always reads the whole stream with an independent gzip reader.
"""
from __future__ import annotations

import gzip
import hashlib
import json
import os
from pathlib import Path
import stat
import struct
import time
import zlib

BLOCK = 4 << 20
HEADER = bytes.fromhex("1f8b08000000000000ff")
SCHEMA = "rigpilotos.gzip-ranges.v1"


def digest(buf):
    return hashlib.sha256(buf).hexdigest()


def _read_index(index, stream, size):
    if index.stat().st_size > 8 << 20:
        raise ValueError("Oversized range map")
    ref = json.loads(index.read_bytes())
    if (ref["schema"] != SCHEMA or ref["block_size"] != BLOCK or ref["bytes"] != size
            or len(ref["ranges"]) != (size + BLOCK - 1) // BLOCK or stream.read(10) != HEADER):
        raise ValueError("Incompatible gzip baseline")
    offset = len(HEADER)
    for row in ref["ranges"]:
        length = row["length"]
        if row["offset"] != offset or type(length) is not int or not 0 < length <= 2 * BLOCK:
            raise ValueError("Invalid gzip offsets")
        offset += length
    if offset + 8 != os.fstat(stream.fileno()).st_size:
        raise ValueError("Truncated gzip baseline")
    return ref["ranges"]


def _encode(block, last):
    encoder = zlib.compressobj(6, zlib.DEFLATED, -15)
    return encoder.compress(block) + encoder.flush(zlib.Z_FINISH if last else zlib.Z_FULL_FLUSH)


def pack(raw: Path, output: Path, index: Path, expected_sha256: str, *, previous=None):
    """Optional previous=(previous_gzip, previous_index) is a cache, never an input authority."""
    if not __debug__:
        raise RuntimeError("Run with normal Python settings")
    size = raw.stat().st_size
    if size <= 0 or raw.is_symlink() or not stat.S_ISREG(raw.stat().st_mode):
        raise ValueError("Expected a non-empty regular disk")
    if output == index or os.path.lexists(output) or os.path.lexists(index):
        raise FileExistsError("Refusing to replace an image or index")
    old, refs = None, ()
    if previous:
        data, table = previous
        try:
            if any(not p.is_file() or p.is_symlink() for p in previous):
                raise ValueError("No reusable index")
            old = data.open("rb")
            refs = _read_index(table, old, size)
        except (KeyError, TypeError, OSError, ValueError, OverflowError):
            if old is not None:
                old.close()
            old = None
    begin = time.monotonic()
    raw_hash = hashlib.sha256()
    gzip_hash = hashlib.sha256()
    ranges = []
    reused = 0
    crc = 0
    pending = output.with_name(output.name + ".partial")
    try:
        with raw.open("rb") as src, pending.open("xb") as dst:
            def emit(data):
                gzip_hash.update(data)
                dst.write(data)

            emit(HEADER)
            for i, pos in enumerate(range(0, size, BLOCK)):
                block = src.read(min(BLOCK, size - pos))
                if len(block) != min(BLOCK, size - pos):
                    raise ValueError("Disk changed during compression")
                raw_hash.update(block)
                crc = zlib.crc32(block, crc)
                identity = digest(block)
                encoded = None
                if old is not None and refs[i].get("raw") == identity:
                    old.seek(refs[i]["offset"])
                    candidate = old.read(refs[i]["length"])
                    if len(candidate) == refs[i]["length"] and digest(candidate) == refs[i].get("encoded"):
                        encoded = candidate
                        reused += 1
                if encoded is None:
                    encoded = _encode(block, pos + len(block) == size)
                ranges.append(dict(offset=dst.tell(), length=len(encoded), raw=identity, encoded=digest(encoded)))
                emit(encoded)
            if src.read(1) or raw_hash.hexdigest() != expected_sha256:
                raise ValueError("Source SHA-256 mismatch")
            emit(struct.pack("<II", crc, size & 0xffffffff))
            dst.flush()
            os.fsync(dst.fileno())
    finally:
        if old is not None:
            old.close()
    encoded_at = time.monotonic()
    check = hashlib.sha256()
    length = 0
    with gzip.open(pending, "rb") as stream:
        while block := stream.read(BLOCK):
            length += len(block)
            if length > size:
                raise ValueError("Uncompressed size exceeds source")
            check.update(block)
    if length != size or check.hexdigest() != expected_sha256:
        raise ValueError("Full image gzip readback mismatch")
    with index.open("x", encoding="ascii") as f:
        json.dump(dict(schema=SCHEMA, bytes=size, block_size=BLOCK, raw_sha256=expected_sha256,
                       gzip_sha256=gzip_hash.hexdigest(), ranges=ranges), f, separators=(",", ":"))
        f.flush()
        os.fsync(f.fileno())
    os.link(pending, output)
    pending.unlink()
    return dict(blocks=len(ranges), reused=reused, encoded=len(ranges)-reused, block_bytes=BLOCK,
                encode_seconds=round(encoded_at-begin, 3), readback_seconds=round(time.monotonic()-encoded_at, 3),
                raw_sha256=expected_sha256, raw_bytes=size, gzip_sha256=gzip_hash.hexdigest(),
                gzip_bytes=output.stat().st_size, index_sha256=digest(index.read_bytes()))
