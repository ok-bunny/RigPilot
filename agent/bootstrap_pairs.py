"""Pinned launcher/updater pairs. Only a locally reviewed release can add a pair.

Keep previously accepted v2 pairs here across ordinary executable releases.
Hashes cover the exact installed files, including any BOM or line endings.
"""
BOOTSTRAP_V2_PAIRS: dict[str, frozenset[tuple[str, str]]] = {
    "windows": frozenset({(
        "e18e27f5b4d063382323619d823cd17b8d7512724dbe53dd4239f338eb8c3dbb",
        "7841e0e08c3f737711c125f40784bb73244fae40c1c531398bc6087256f2ddc3",
    )}),
    "linux": frozenset({(
        "73a6f3442b35e21ddb21c0758a824ad098c95e441511238faa3e870ff07b2353",
        "dcaca4628b7ca229967b33088482a1caf78ae3397daa969360e2950918dad7f4",
    )}),
}
