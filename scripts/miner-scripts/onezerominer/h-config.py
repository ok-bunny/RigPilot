def configure(algorithm):
    if algorithm == "pearlhash":
        return {"resource": "gpu", "coins": ["PEARL", "PRL"]}
    if algorithm == "xelishashv3":
        return {"resource": "gpu", "coins": ["XEL", "XELIS"]}
    if algorithm == "cryptix_ox8":
        return {"resource": "gpu", "coins": ["CPAY", "CRYPTIX"]}
    if algorithm == "qhash":
        return {"resource": "gpu", "coins": ["QUBIT", "QUBITCOIN", "QTC"]}
    if algorithm == "quantus":
        return {"resource": "gpu", "coins": ["QUANTUS", "QTC", "QUAN"]}
    if algorithm == "poseidon2b":
        return {"resource": "gpu", "coins": ["NOID", "PARANO1D"]}
    return {}
