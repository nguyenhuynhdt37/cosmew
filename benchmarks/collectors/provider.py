"""Permit-listed Responses relay for a benchmark-owned OpenAI API credential.

This listener never stores request input, instructions, headers, or model output.
It blocks alternate models and reasoning values before any request is forwarded.
"""
from __future__ import annotations

import decimal
import http.server
import hmac
import json
import re
import threading
import time
import urllib.error
import urllib.request

from adapters.cli import EFFORT, MODEL

UPSTREAM = "https://api.openai.com"
MODEL_REVISION = re.compile(r"gpt-6-sol(?:-\d{4}-\d{2}-\d{2})?")


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        return None


class Budget:
    def __init__(self, limit, upper_charge):
        if not all(value.is_finite() and value > 0 for value in (limit, upper_charge)):
            raise ValueError("Budget and verified maximum charge must be positive")
        if upper_charge > limit:
            raise ValueError("Budget cannot cover one request at its verified maximum")
        self.limit = limit
        self.upper_charge = upper_charge
        self.reserved = decimal.Decimal(0)
        self.lock = threading.Lock()

    def reserve(self):
        with self.lock:
            if self.reserved + self.upper_charge > self.limit:
                return False
            self.reserved += self.upper_charge
            return True


class MeasurementHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def _error(self, status, message):
        payload = json.dumps({"error": {"message": message, "type": "invalid_request_error"}}).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def _query_upstream(self, path, method, data=None):
        request = urllib.request.Request(
            UPSTREAM + path, method=method, data=data,
            headers={"Authorization": "Bearer " + self.server.credential, "Content-Type": "application/json",
                     "Accept": "text/event-stream, application/json", "Accept-Encoding": "identity"},
        )
        return self.server.opener.open(request, timeout=50)

    def _authorized(self):
        supplied = self.headers.get("Authorization", "")
        return hmac.compare_digest(supplied, "Bearer " + self.server.local_token)

    def do_GET(self):
        if not self._authorized():
            self._error(401, "Unauthorized local caller")
            return
        if self.path not in ("/v1/models", "/v1/models/" + MODEL):
            self._error(404, "Unregistered route")
            return
        try:
            with self._query_upstream("/v1/models/" + MODEL, "GET") as response:
                body = json.loads(response.read(1_000_000))
                if body.get("id") != MODEL:
                    raise ValueError("Unverified model metadata")
                metadata = {"id": MODEL, "object": "model", "owned_by": body.get("owned_by")}
        except (OSError, ValueError):
            self._error(502, "Model catalog verification failed upstream")
            return
        if self.path == "/v1/models":
            metadata = {"object": "list", "data": [metadata]}
        payload = json.dumps(metadata).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_POST(self):
        if not self._authorized():
            self._error(401, "Unauthorized local caller")
            return
        meta = {"start_ns": time.monotonic_ns(), "path": self.path if self.path == "/v1/responses" else None,
                "forwarded": False, "usage": None, "response_model": None, "first_text_ns": None}
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if self.path != "/v1/responses" or not 0 < length <= 16 * 1024 * 1024:
                self._error(400, "Unregistered request shape")
                return
            data = self.rfile.read(length)
            payload = json.loads(data)
            reasoning = payload.get("reasoning")
            effort = reasoning.get("effort") if isinstance(reasoning, dict) else None
            meta.update({"is_requested_model": payload.get("model") == MODEL, "is_requested_effort": effort == EFFORT})
            if payload.get("model") != MODEL or effort != EFFORT or payload.get("service_tier") not in (None, "default"):
                self._error(400, "Request outside the model, effort, or service tier protocol")
                return
            if not self.server.budget.reserve():
                self._error(429, "Benchmark budget exhausted")
                return
            meta["forwarded"] = True
            with self._query_upstream(self.path, "POST", data) as response:
                meta["http_status"] = response.status
                content_type = response.headers.get_content_type()
                self.send_response(response.status)
                self.send_header("Content-Type", content_type)
                self.end_headers()
                if content_type == "text/event-stream":
                    for line in response:
                        if line.startswith(b"data: "):
                            self._observe(line[6:], meta)
                        self.wfile.write(line)
                        self.wfile.flush()
                else:
                    output = response.read(16 * 1024 * 1024)
                    self._observe(output, meta)
                    self.wfile.write(output)
        except urllib.error.HTTPError as error:
            meta["http_status"] = error.code
            self._error(error.code, "Provider returned an error")
        except (OSError, ValueError, AttributeError) as error:
            meta["failure_class"] = type(error).__name__
        finally:
            meta["end_ns"] = time.monotonic_ns()
            self.server.receipts.append(meta)

    @staticmethod
    def _observe(raw, meta):
        try:
            event = json.loads(raw)
        except ValueError:
            return
        if not isinstance(event, dict):
            return
        if event.get("type") == "response.output_text.delta" and meta["first_text_ns"] is None:
            meta["first_text_ns"] = time.monotonic_ns()
        response = event.get("response", event)
        if not isinstance(response, dict):
            return
        model = response.get("model")
        if isinstance(model, str):
            meta["response_model"] = model if MODEL_REVISION.fullmatch(model) else "unexpected_model"
        reported = response.get("usage")
        if not isinstance(reported, dict):
            return

        def counter(mapping, name):
            if not isinstance(mapping, dict):
                return None
            value = mapping.get(name)
            return value if type(value) is int and value >= 0 else None

        meta["usage"] = {
            "input_tokens": counter(reported, "input_tokens"), "output_tokens": counter(reported, "output_tokens"),
            "cached_input_tokens": counter(reported.get("input_tokens_details"), "cached_tokens"),
            "reasoning_tokens": counter(reported.get("output_tokens_details"), "reasoning_tokens"),
        }


class Relay(http.server.ThreadingHTTPServer):
    def __init__(self, credential, local_token, budget):
        super().__init__(("127.0.0.1", 0), MeasurementHandler)
        self.credential = credential
        self.local_token = local_token
        self.budget = budget
        self.receipts = []
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
