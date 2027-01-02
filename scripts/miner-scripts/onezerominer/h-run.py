def launch(platform, release, algorithm):
    return {"format": "argv", "flags": {
        "algorithm": "--algo", "pool": "--pool", "user": "--wallet",
        "password": "--pass", "worker": "--worker", "api": "--api-port"}}
