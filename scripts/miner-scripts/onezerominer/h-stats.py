def stats(platform, release, algorithm):
    return {"kind": "http_json", "path": "/", "profile": {
        "version": 1, "source": "http_json", "max_age": 30, "unit": "H/s",
        "rows": "algos", "algorithm_path": "name", "rates": ["total_hashrate"],
        "shares": {"accepted": "total_accepted_shares", "rejected": "total_rejected_shares"},
        "devices": {"kind": "bus_rates", "path": "devices", "bus": "bus_id", "rates": "hashrates"}}}
