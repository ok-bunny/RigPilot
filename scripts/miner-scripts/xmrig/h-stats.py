def stats(platform, release, algorithm):
    return {"kind": "http_json", "path": "/2/summary", "profile": {
        "version": 1, "source": "http_json", "max_age": 30, "algorithm": algorithm,
        "unit": "H/s", "rates": ["hashrate.total.0", "hashrate.total.1", "hashrate.total.2"],
        "shares": {"accepted": "results.shares_good", "total": "results.shares_total"}}}
