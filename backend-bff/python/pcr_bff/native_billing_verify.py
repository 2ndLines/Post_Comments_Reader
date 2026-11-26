from __future__ import annotations

import base64
import json
import math
import os
import re
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import NAMESPACE_URL, UUID, uuid5

from cryptography import x509
from cryptography.exceptions import InvalidSignature, UnsupportedAlgorithm
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, padding, rsa
from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature
from cryptography.x509.oid import ObjectIdentifier

from pcr_bff.public_routes import storekit_product_tiers
from pcr_bff.security import GatewayError, Principal

_SIGNING_CERTIFICATE_OID = ObjectIdentifier("1.2.840.113635.100.6.11.1")
_SIGNING_INTERMEDIATE_OID = ObjectIdentifier("1.2.840.113635.100.6.2.1")
_JWS_SEGMENT = re.compile(r"[A-Za-z0-9_-]+")
_CERTIFICATE_ERROR = (ValueError, InvalidSignature, UnsupportedAlgorithm, x509.ExtensionNotFound)
type _VerificationKey = ec.EllipticCurvePublicKey | rsa.RSAPublicKey


@dataclass(frozen=True)
class StoreKitVerificationConfig:
    bundle_ids: tuple[str, ...]
    product_tiers: Mapping[str, str]
    enforce_signature: bool
    production: bool
    pinned_key: _VerificationKey | None = None
    trusted_roots: tuple[x509.Certificate, ...] = ()

    @classmethod
    def from_env(cls, env: Mapping[str, str] | None = None) -> StoreKitVerificationConfig:
        source = os.environ if env is None else env
        production = source.get("NODE_ENV", "").strip().lower() == "production"
        bundles = tuple(
            bundle.strip()
            for bundle in source.get("PCR_APPLE_BUNDLE_IDS", "").split(",")
            if bundle.strip()
        )
        return cls(
            bundles or ("com.pcr.app",),
            storekit_product_tiers(source),
            production or source.get("PCR_STOREKIT_JWS_VERIFY") != "0",
            production,
            _load_pinned_key(source.get("PCR_STOREKIT_PUBLIC_KEY_PEM", "")),
            _load_roots(source.get("PCR_STOREKIT_TRUSTED_ROOTS_PEM", "")),
        )


@dataclass(frozen=True)
class VerifiedStoreKitTransaction:
    transaction_id: str
    original_transaction_id: str
    product_id: str
    tier: str
    expires_at_epoch_ms: int | float | None


def _load_pinned_key(value: str) -> _VerificationKey | None:
    if not value.strip():
        return None
    try:
        key = serialization.load_pem_public_key(value.strip().encode())
    except (ValueError, UnsupportedAlgorithm):
        return None
    return key if isinstance(key, (ec.EllipticCurvePublicKey, rsa.RSAPublicKey)) else None


def _load_roots(value: str) -> tuple[x509.Certificate, ...]:
    try:
        return tuple(x509.load_pem_x509_certificates(value.strip().encode()))
    except ValueError:
        return ()


def _base64url(segment: str) -> bytes:
    if _JWS_SEGMENT.fullmatch(segment) is None:
        raise ValueError("Invalid URL-safe base64")
    return base64.b64decode(segment + "=" * (-len(segment) % 4), altchars=b"-_", validate=True)


def _parse_json(segment: str) -> dict[str, object]:
    value: object = json.loads(_base64url(segment).decode())
    if not isinstance(value, dict):
        raise ValueError("JWS segment must contain a JSON object")
    return value


def _certificate_path(value: object) -> tuple[x509.Certificate, ...]:
    if not isinstance(value, list) or len(value) not in (2, 3):
        raise ValueError("Invalid certificate chain length")
    certificates: list[x509.Certificate] = []
    for encoded in value:
        if not isinstance(encoded, str):
            raise ValueError("Invalid certificate chain encoding")
        certificates.append(
            x509.load_der_x509_certificate(base64.b64decode(encoded, validate=True))
        )
    return tuple(certificates)


def _valid_on(certificate: x509.Certificate, now: datetime) -> bool:
    return certificate.not_valid_before_utc <= now <= certificate.not_valid_after_utc


def _is_ca(certificate: x509.Certificate, ca_below: int) -> bool:
    constraints = certificate.extensions.get_extension_for_class(x509.BasicConstraints).value
    key_usage = certificate.extensions.get_extension_for_class(x509.KeyUsage).value
    return bool(
        constraints.ca
        and key_usage.key_cert_sign
        and (constraints.path_length is None or constraints.path_length >= ca_below)
    )


def _anchor_storekit_leaf(
    path: tuple[x509.Certificate, ...], roots: tuple[x509.Certificate, ...], now: datetime
) -> ec.EllipticCurvePublicKey | None:
    leaf, intermediate = path[:2]
    leaf.extensions.get_extension_for_oid(_SIGNING_CERTIFICATE_OID)
    intermediate.extensions.get_extension_for_oid(_SIGNING_INTERMEDIATE_OID)
    basic = leaf.extensions.get_extension_for_class(x509.BasicConstraints).value
    usage = leaf.extensions.get_extension_for_class(x509.KeyUsage).value
    if basic.ca or not usage.digital_signature or not _is_ca(intermediate, 0):
        return None
    if not _valid_on(leaf, now) or not _valid_on(intermediate, now):
        return None
    leaf.verify_directly_issued_by(intermediate)
    presented_root = path[2].fingerprint(hashes.SHA256()) if len(path) == 3 else None
    for root in roots:
        try:
            if presented_root is not None and root.fingerprint(hashes.SHA256()) != presented_root:
                continue
            if not _is_ca(root, 1) or not _valid_on(root, now):
                continue
            intermediate.verify_directly_issued_by(root)
        except _CERTIFICATE_ERROR:
            continue
        key = leaf.public_key()
        return key if isinstance(key, ec.EllipticCurvePublicKey) else None
    return None


def _verification_key(
    header: Mapping[str, object], config: StoreKitVerificationConfig, now_ms: int
) -> _VerificationKey | None:
    if "x5c" not in header:
        return config.pinned_key
    if not config.trusted_roots:
        return None
    return _anchor_storekit_leaf(
        _certificate_path(header["x5c"]),
        config.trusted_roots,
        datetime.fromtimestamp(now_ms / 1000, tz=UTC),
    )


def _valid_signature(
    segments: list[str],
    header: Mapping[str, object],
    config: StoreKitVerificationConfig,
    now_ms: int,
) -> bool:
    try:
        key = _verification_key(header, config, now_ms)
        signature = _base64url(segments[2])
        message = ".".join(segments[:2]).encode("ascii")
        match header.get("alg"), key:
            case "ES256", ec.EllipticCurvePublicKey() if isinstance(key.curve, ec.SECP256R1):
                if len(signature) != 64:
                    return False
                der_signature = encode_dss_signature(
                    int.from_bytes(signature[:32]), int.from_bytes(signature[32:])
                )
                key.verify(der_signature, message, ec.ECDSA(hashes.SHA256()))
            case "RS256", rsa.RSAPublicKey() if key.key_size >= 2048:
                key.verify(signature, message, padding.PKCS1v15(), hashes.SHA256())
            case _:
                return False
    except _CERTIFICATE_ERROR:
        return False
    return True


def storekit_app_account_token(principal: Principal) -> str:
    """StoreKit UUID used to scope signed purchases to a fixed account and home region."""
    return str(uuid5(NAMESPACE_URL, f"pcr://storekit/{principal.home_region}/{principal.user_id}"))


def _str_claim(claims: Mapping[str, object], key: str) -> str:
    value = claims.get(key)
    return value.strip() if isinstance(value, str) else ""


def _invalid_jws(trace_id: str) -> GatewayError:
    return GatewayError(
        401, "STOREKIT_JWS_INVALID", "Invalid StoreKit signed transaction.", trace_id
    )


def _verify_account_claim(
    claims: Mapping[str, object], principal: Principal, production: bool, trace_id: str
) -> None:
    if "appAccountToken" not in claims and not production:
        return
    try:
        token = str(UUID(_str_claim(claims, "appAccountToken")))
    except ValueError:
        token = ""
    if token != storekit_app_account_token(principal):
        raise GatewayError(
            403,
            "STOREKIT_ACCOUNT_MISMATCH",
            "StoreKit transaction account is not authorized.",
            trace_id,
        )


def _subscription_expiry(
    claims: Mapping[str, object], now_ms: int, production: bool, trace_id: str
) -> int | float | None:
    if "revocationDate" in claims:
        raise GatewayError(
            403, "STOREKIT_TRANSACTION_REVOKED", "StoreKit transaction has been revoked.", trace_id
        )
    if "expiresDate" not in claims and not production:
        return None
    expires_ms = claims.get("expiresDate")
    if type(expires_ms) in (int, float) and isinstance(expires_ms, (int, float)):
        if now_ms < expires_ms <= 8_640_000_000_000_000 and math.isfinite(expires_ms):
            return expires_ms
    raise GatewayError(
        403, "STOREKIT_SUBSCRIPTION_EXPIRED", "StoreKit subscription has expired.", trace_id
    )


def _configured_tier(
    bundle: str,
    product: str,
    expected_product: str | None,
    config: StoreKitVerificationConfig,
    trace_id: str,
) -> str:
    if bundle not in config.bundle_ids:
        raise GatewayError(
            403,
            "STOREKIT_BUNDLE_MISMATCH",
            "StoreKit transaction bundleId is not authorized.",
            trace_id,
        )
    if expected_product is not None and product != expected_product:
        raise GatewayError(
            400,
            "STOREKIT_PRODUCT_MISMATCH",
            "StoreKit transaction productId does not match request.",
            trace_id,
        )
    tier = config.product_tiers.get(product)
    if tier not in ("PLUS", "PRO"):
        raise GatewayError(
            400,
            "STOREKIT_PRODUCT_UNKNOWN",
            "StoreKit productId is not registered in billing catalog.",
            trace_id,
        )
    return tier


def verify_signed_transaction(
    jws: str,
    expected_product: str | None,
    principal: Principal,
    config: StoreKitVerificationConfig,
    now_ms: int,
    trace_id: str,
) -> VerifiedStoreKitTransaction:
    segments = jws.split(".")
    if len(segments) != 3 or any(_JWS_SEGMENT.fullmatch(segment) is None for segment in segments):
        raise _invalid_jws(trace_id)
    try:
        header, claims = _parse_json(segments[0]), _parse_json(segments[1])
    except (ValueError, RecursionError):
        raise _invalid_jws(trace_id) from None
    if config.enforce_signature and not _valid_signature(segments, header, config, now_ms):
        raise GatewayError(
            401,
            "STOREKIT_JWS_SIGNATURE_INVALID",
            "StoreKit transaction JWS cryptographic signature verification failed.",
            trace_id,
        )
    transaction_id = _str_claim(claims, "transactionId")
    original_id = _str_claim(claims, "originalTransactionId") or transaction_id
    product = _str_claim(claims, "productId")
    bundle = _str_claim(claims, "bundleId")
    if not transaction_id or not bundle or not product:
        raise _invalid_jws(trace_id)
    tier = _configured_tier(bundle, product, expected_product, config, trace_id)
    expires_ms = _subscription_expiry(claims, now_ms, config.production, trace_id)
    if config.production and _str_claim(claims, "environment") != "Production":
        raise GatewayError(
            403,
            "STOREKIT_ENVIRONMENT_MISMATCH",
            "StoreKit environment is not authorized.",
            trace_id,
        )
    _verify_account_claim(claims, principal, config.production, trace_id)
    return VerifiedStoreKitTransaction(transaction_id, original_id, product, tier, expires_ms)
