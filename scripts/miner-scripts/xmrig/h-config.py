def configure(algorithm):
    if algorithm == "rx/0":
        return {"resource": "cpu", "coins": ["XMR"]}
    if algorithm == "rx/wow":
        return {"resource": "cpu", "coins": ["WOW"]}
    if algorithm == "rx/arq":
        return {"resource": "cpu", "coins": ["ARQ"]}
    return {}
