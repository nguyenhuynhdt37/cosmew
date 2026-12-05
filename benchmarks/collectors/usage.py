"""Normalize complete provider usage without double-counting cache or reasoning."""
from __future__ import annotations

TOKENS = ("input_tokens", "output_tokens", "cached_input_tokens", "reasoning_tokens")


def aggregate_usage(receipts):
    attempts = [receipt for receipt in receipts if receipt["forwarded"]]
    result = {}
    for field in TOKENS:
        values = [(receipt.get("usage") or {}).get(field) for receipt in attempts]
        result[field] = sum(values) if values and all(value is not None for value in values) else None
    total_input = result["input_tokens"]
    output = result["output_tokens"]
    cached = result["cached_input_tokens"]
    cache_valid = cached is not None and total_input is not None and 0 <= cached <= total_input
    output_details_valid = (
        result["reasoning_tokens"] is not None and output is not None and 0 <= result["reasoning_tokens"] <= output
    )
    if not output_details_valid:
        result["reasoning_tokens"] = None
    request_context = [(receipt.get("usage") or {}).get("input_tokens") for receipt in attempts]
    complete_context = bool(request_context) and all(value is not None for value in request_context)
    return result | {
        "provider_request_attempts": len(attempts),
        "provider_usage_complete": bool(attempts) and total_input is not None and output is not None,
        "total_tokens": total_input + output if total_input is not None and output is not None else None,
        "uncached_input_tokens": total_input - cached if cache_valid else None,
        "cache_hit_percent": 100 * cached / total_input if cache_valid and total_input else None,
        "peak_provider_input_tokens": max(request_context) if complete_context else None,
        "average_provider_input_tokens": sum(request_context) / len(request_context) if complete_context else None,
    }
