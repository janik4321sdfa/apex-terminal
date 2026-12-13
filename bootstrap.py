"""AES-256-GCM file vault helper for encrypted public hosting.

Formats:
  - APXV1 (raw 256-bit hex key from VAULT_KEY secret):
      b"APXV1" (5B) || nonce (12B) || AES-256-GCM(plaintext)
  - APXB1 (passphrase via PBKDF2-HMAC-SHA256 200_000 iters -> AES-256-GCM, WebCrypto compatible):
      b"APXB1" (5B) || salt (16B) || nonce (12B) || AES-256-GCM(gzip(plaintext))
"""
from __future__ import annotations

import argparse
import gzip
import hashlib
import os
import sys
from pathlib import Path

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

MAGIC_V = b"APXV1"
MAGIC_B = b"APXB1"
PBKDF2_ITERS = 200_000


def _parse_hex_key(raw: str) -> bytes:
    s = raw.strip().strip('"').strip("'").lstrip("\ufeff")
    key = bytes.fromhex(s)
    if len(key) != 32:
        raise ValueError(f"Expected 32-byte (64-hex) key, got {len(key)} bytes")
    return key


def encrypt_vault_bytes(data: bytes, key_hex: str) -> bytes:
    key = _parse_hex_key(key_hex)
    nonce = os.urandom(12)
    ct = AESGCM(key).encrypt(nonce, data, MAGIC_V)
    return MAGIC_V + nonce + ct


def decrypt_vault_bytes(blob: bytes, key_hex: str) -> bytes:
    if len(blob) < 5 + 12 + 16 or blob[:5] != MAGIC_V:
        raise ValueError("Invalid APXV1 header")
    key = _parse_hex_key(key_hex)
    nonce = blob[5:17]
    ct = blob[17:]
    return AESGCM(key).decrypt(nonce, ct, MAGIC_V)


def encrypt_browser_bytes(data: bytes, passphrase: str, compress: bool = True) -> bytes:
    pw = passphrase.strip().strip('"').strip("'").lstrip("\ufeff").encode("utf-8")
    if not pw:
        raise ValueError("Empty passphrase")
    payload = gzip.compress(data, compresslevel=6) if compress else data
    salt = os.urandom(16)
    nonce = os.urandom(12)
    key = hashlib.pbkdf2_hmac("sha256", pw, salt, PBKDF2_ITERS, dklen=32)
    ct = AESGCM(key).encrypt(nonce, payload, MAGIC_B)
    return MAGIC_B + salt + nonce + ct


def decrypt_browser_bytes(blob: bytes, passphrase: str, decompress: bool = True) -> bytes:
    if len(blob) < 5 + 16 + 12 + 16 or blob[:5] != MAGIC_B:
        raise ValueError("Invalid APXB1 header")
    pw = passphrase.strip().strip('"').strip("'").lstrip("\ufeff").encode("utf-8")
    salt = blob[5:21]
    nonce = blob[21:33]
    ct = blob[33:]
    key = hashlib.pbkdf2_hmac("sha256", pw, salt, PBKDF2_ITERS, dklen=32)
    pt = AESGCM(key).decrypt(nonce, ct, MAGIC_B)
    return gzip.decompress(pt) if decompress else pt


def main() -> int:
    ap = argparse.ArgumentParser(description="AES-256-GCM file vault utility")
    ap.add_argument("mode", choices=["enc", "dec", "benc", "bdec"])
    ap.add_argument("src", type=Path)
    ap.add_argument("dst", type=Path)
    ap.add_argument("--key-env", default="VAULT_KEY")
    args = ap.parse_args()

    secret = os.environ.get(args.key_env, "")
    if not secret:
        print(f"Missing env var {args.key_env}", file=sys.stderr)
        return 2

    raw = args.src.read_bytes()
    if args.mode == "enc":
        out = encrypt_vault_bytes(raw, secret)
    elif args.mode == "dec":
        out = decrypt_vault_bytes(raw, secret)
    elif args.mode == "benc":
        out = encrypt_browser_bytes(raw, secret, compress=True)
    else:
        out = decrypt_browser_bytes(raw, secret, decompress=True)

    args.dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = args.dst.with_suffix(args.dst.suffix + ".tmp")
    tmp.write_bytes(out)
    tmp.replace(args.dst)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
