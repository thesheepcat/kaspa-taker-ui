#!/usr/bin/env python3
"""Generate tests/fixtures/vectors.json from satkas' own code.

Usage: SATKAS_PATH=/path/to/satkas python3 scripts/vectors/gen_vectors.py

Imports only pure-Python satkas modules (klib). The quote identities live in `Taker._expected_locks`, whose module
pulls in network dependencies, so that one method is read from taker.py's source with `ast` and executed as is.
Deterministic: the same satkas revision always produces the same file.
"""
import ast
import json
import math
import os
import random
import sys
from pathlib import Path

SATKAS = os.environ.get('SATKAS_PATH')
if not SATKAS:
    sys.exit('Set SATKAS_PATH to the satkas repository')
sys.path.insert(0, SATKAS)
os.environ['KAS_NETWORK_PREFIX'] = 'kaspa'

from satkas.core.klib.kaddress import get_pubkey_hash, p2pk_address, p2sh_address_from_script  # noqa: E402
from satkas.core.klib.ktx_mass import estimate_funding_mass, estimate_spend_mass  # noqa: E402
from satkas.core.klib.scripting import build_contract_script, build_spend_script  # noqa: E402

OUT = Path(__file__).resolve().parents[2] / 'tests' / 'fixtures' / 'vectors.json'
rng = random.Random(20261210)


def rand_bytes(n):
    return bytes(rng.getrandbits(8) for _ in range(n))


def load_expected_locks():
    src = (Path(SATKAS) / 'satkas' / 'core' / 'swapper' / 'taker.py').read_text()
    for node in ast.walk(ast.parse(src)):
        if isinstance(node, ast.FunctionDef) and node.name == '_expected_locks':
            module = ast.Module(body=[node], type_ignores=[])
            scope = {'floor': math.floor, 'ceil': math.ceil}
            exec(compile(module, 'taker.py', 'exec'), scope)
            fn = scope['_expected_locks']
            return lambda *a, **kw: fn(None, *a, **kw)
    sys.exit('_expected_locks not found in taker.py')


def contracts():
    out = []
    locktimes = [1, 0x7f, 0x80, 0xff, 0x100, 0xffff, 0x10000, 2**31, 2**32, 2**40, 1796927632000, 1765400000000,
                 2**48 - 1, 2**56]
    for lt in locktimes:
        secret_hash, pkh_r, pkh_s = rand_bytes(32), rand_bytes(32), rand_bytes(32)
        script = build_contract_script(secret_hash, pkh_r, lt, pkh_s)
        out.append({
            'secretHash': secret_hash.hex(), 'receiverPkh': pkh_r.hex(), 'senderPkh': pkh_s.hex(),
            'locktimeMs': str(lt), 'script': script.hex(), 'p2sh': p2sh_address_from_script(script),
        })
    return out


def rand_xonly_pubkey():
    """A random x coordinate that is on secp256k1 (x^3 + 7 is a square mod p)."""
    p = 2**256 - 2**32 - 977
    while True:
        x = int.from_bytes(rand_bytes(32), 'big')
        if x < p and pow((x**3 + 7) % p, (p - 1) // 2, p) == 1:
            return x.to_bytes(32, 'big')


def addresses():
    out = []
    for _ in range(6):
        pub = rand_xonly_pubkey()
        out.append({'pubkey': pub.hex(), 'address': p2pk_address(pub), 'pkh': get_pubkey_hash(pub).hex()})
    return out


def spend_scripts():
    out = []
    for refund in (False, True):
        sig, pub, secret = rand_bytes(65), rand_bytes(32), rand_bytes(32)
        contract = build_contract_script(rand_bytes(32), rand_bytes(32), 1796927632000, rand_bytes(32))
        script = build_spend_script(sig, pub, contract, refund=refund, secret=None if refund else secret)
        out.append({
            'refund': refund, 'signature': sig.hex(), 'pubkey': pub.hex(), 'secret': None if refund else secret.hex(),
            'contract': contract.hex(), 'script': script.hex(),
        })
    return out


def masses():
    amounts = [1, 50_000_000, 100_000_000, 1_000_000_000, 10_000_000_000, 1_000_000_000_000]
    return [{'sompi': str(a), 'spend': estimate_spend_mass(a), 'funding': estimate_funding_mass(a)} for a in amounts]


def locks():
    expected_locks = load_expected_locks()
    out = []
    for _ in range(120):
        swap_type = rng.choice(['sat2kas', 'kas2sat'])
        price = round(rng.uniform(5, 200), rng.choice([0, 1, 2, 4]))
        fees = {
            'kas_spend': rng.choice([0, 0.001815, 0.00181, round(rng.uniform(0, 0.01), 8)]),
            'btc_spend': 0,
            'ln_fee': rng.choice([0, 1, 20, rng.randint(0, 500)]),
            'kas_fund': rng.choice([0, 0.002047, round(rng.uniform(0, 0.01), 8)]),
            'btc_fund': 0,
        }
        if rng.random() < 0.5:
            named = {'kas': rng.choice([1, 10, 100, 1234.5, round(rng.uniform(1, 50000), rng.randint(0, 8))])}
            res = expected_locks(swap_type, kas_amount=named['kas'], price=price, fees=fees)
        else:
            named = {'sat': rng.choice([1000, 5009, 100000, rng.randint(100, 5_000_000)])}
            res = expected_locks(swap_type, sat_amount=named['sat'], price=price, fees=fees)
        out.append({'swapType': swap_type, 'named': named, 'price': price, 'fees': fees,
                    'locks': None if res[0] is None else [res[0], res[1]]})
    return out


def canonical():
    """Payload texts as Python prints them, with whether a JS client may sign that value.

    `portable` = Python re-dumps JS's JSON.stringify of the value unchanged: integers (JS prints whole floats as
    integers, which Python then reads as int) and non-integers with 1e-4 <= |x| < 1e16.
    """
    values = [0, 1, -1, 100, 10**15, 10**20, 0.5, 100.001815, 0.001815, 0.0001, 0.00012345, 1234567.89012345,
              9999999999999998.0, 1e16, 1e-5, 0.00009999, 1e21, 2.5e-7]
    values += [round(rng.uniform(0.0001, 1e6), rng.randint(1, 8)) for _ in range(40)]
    out = []
    for v in values:
        text = json.dumps({'swap_type': 'kas2sat', 'kas_amount': v, 'sat_amount': None}, separators=(',', ':'))
        out.append({'text': text, 'portable': isinstance(v, int) or (v.is_integer() and abs(v) < 1e21) or 1e-4 <= abs(v) < 1e16})
    return out


def main():
    data = {
        'generatedFrom': 'satkas',
        'contracts': contracts(),
        'addresses': addresses(),
        'spendScripts': spend_scripts(),
        'masses': masses(),
        'locks': locks(),
        'canonical': canonical(),
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(data, indent=1) + '\n')
    print(f'wrote {OUT}')


if __name__ == '__main__':
    main()
