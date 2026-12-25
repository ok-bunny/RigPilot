def configure(algorithm):
    if algorithm == "pearlhash":
        return {"resource": "gpu", "coins": ["PEARL", "PRL"]}
    if algorithm == "randomx":
        return {"resource": "cpu", "coins": ["XMR"]}
    if algorithm == "quantus":
        return {"resource": "gpu", "coins": ["QTC", "QUANTUS"]}
    if algorithm == "kawpow":
        return {"resource": "gpu", "coins": ["RVN", "QUAI"]}
    if algorithm == "autolykos2":
        return {"resource": "gpu", "coins": ["ERG"]}
    if algorithm == "etchash":
        return {"resource": "gpu", "coins": ["ETC"]}
    if algorithm == "ethash":
        return {"resource": "gpu", "coins": ["ETHW"]}
    if algorithm == "firopow":
        return {"resource": "gpu", "coins": ["FIRO"]}
    if algorithm == "progpow_zano":
        return {"resource": "gpu", "coins": ["ZANO"]}
    if algorithm == "evrprogpow":
        return {"resource": "gpu", "coins": ["EVR"]}
    if algorithm == "meowpow":
        return {"resource": "gpu", "coins": ["MEWC"]}
    if algorithm == "fishhash":
        return {"resource": "gpu", "coins": ["IRON"]}
    if algorithm == "ghostrider":
        return {"resource": "cpu", "coins": ["RTM"]}
    if algorithm == "randomarq":
        return {"resource": "cpu", "coins": ["ARQ"]}
    if algorithm == "qhash":
        return {"resource": "gpu", "coins": ["QUBIT"]}
    if algorithm == "verushash":
        return {"resource": "cpu", "coins": ["VRSC"]}
    return {}
