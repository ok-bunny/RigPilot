def configure(algorithm):
    if algorithm == "pearlhash":
        return {"resource": "gpu", "coins": ["PEARL", "PRL"]}
    if algorithm == "quantus":
        return {"resource": "gpu", "coins": ["QTC", "QUANTUS"]}
    if algorithm == "proxima":
        return {"resource": "gpu", "coins": ["PROX"]}
    if algorithm == "tenrai":
        return {"resource": "gpu", "coins": ["TRAI"]}
    return {}
