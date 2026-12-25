def stats(platform, release, algorithm):
    fields = {"version": 1, "source": "http_json", "max_age": 30, "rows": "algorithms",
              "algorithm_path": "name", "unit": "H/s",
              "rates": ["hashrate.now", "hashrate.1min", "hashrate.1m"],
              "shares": {"accepted": "shares.accepted", "rejected": "shares.rejected"}}
    summary = {"kind": "http_json", "path": "/", "profile": fields}
    if algorithm == "randomx":
        return summary
    if algorithm == "randomarq":
        return summary
    if algorithm == "ghostrider":
        return summary
    if algorithm == "verushash":
        return summary
    gpu = {**fields, "devices": {"path": "hashrate.gpu", "kind": "gpu_keys"}}
    return {"kind": "http_json", "path": "/", "profile": gpu}
