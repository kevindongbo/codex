"""Server-side client for the documented JFWMS OAuth and inventory API."""
import hashlib
import hmac
import json
import os
import re
import secrets
import time
from dataclasses import dataclass, field
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

WAREHOUSES = "/api/warehouse/getList"
INVENTORY = "/api/inventory/queryInventory"
ORDERS = "/api/order/page"


class WmsError(Exception):
    def __init__(self, code, request_id=""):
        super().__init__(code)
        self.code = code
        self.request_id = request_id


@dataclass(frozen=True)
class WmsConfig:
    base_url: str
    domain: str
    client_id: str = field(repr=False)
    client_secret: str = field(repr=False)

    @classmethod
    def from_environment(cls):
        values = [os.getenv("JFWMS_" + name, "").strip() for name in ("BASE_URL", "DOMAIN", "CLIENT_ID", "CLIENT_SECRET")]
        if not all(values):
            raise WmsError("not_configured")
        try:
            url = urlsplit(values[0])
            valid = (
                url.scheme == "https" and url.hostname and not url.username and not url.password
                and url.path in ("", "/") and not url.query and not url.fragment and url.port in (None, 443)
            )
        except ValueError:
            valid = False
        if not valid:
            raise WmsError("invalid_config")
        return cls(values[0].rstrip("/"), *values[1:])


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _provider_code(value):
    value = str(value)
    return value if re.fullmatch(r"-?\d{1,8}", value) else "invalid_response"


def _request_id(value):
    return value if isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,80}", value) else ""


class WmsClient:
    def __init__(self, config=None):
        self.config = config or WmsConfig.from_environment()
        self.opener = build_opener(NoRedirect())

    def _request(self, path, *, params=None, body=None, headers=None):
        url = self.config.base_url + path
        if params:
            url += "?" + urlencode(params)
        req = Request(url, data=None if body is None else json.dumps(body).encode("utf-8"), headers=headers or {})
        status = 200
        try:
            try:
                response = self.opener.open(req, timeout=12)
            except HTTPError as exc:
                status = exc.code
                response = exc
            with response:
                raw = response.read(4_000_001)
            if len(raw) > 4_000_000:
                raise WmsError("response_too_large")
            result = json.loads(raw)
        except (URLError, OSError):
            raise WmsError("network") from None
        except (ValueError, UnicodeError):
            raise WmsError(f"http_{status}" if status != 200 else "invalid_response") from None

        if not isinstance(result, dict):
            raise WmsError("invalid_response")
        code = _provider_code(result.get("code"))
        request_id = _request_id(result.get("requestId"))
        if status >= 500 or status == 429:
            raise WmsError(f"http_{status}", request_id)
        if code != "0":
            raise WmsError(code, request_id)
        if status != 200 or "data" not in result:
            raise WmsError("invalid_response", request_id)
        return result["data"], request_id

    def authorize(self, email, token):
        key, _ = self._request("/api/oauth/authorize", params={
            "domain": self.config.domain, "clientId": self.config.client_id,
            "email": email, "token": token,
        })
        if not isinstance(key, str) or not key.strip():
            raise WmsError("invalid_response")
        data, _ = self._request("/api/oauth/accessToken", params={
            "clientId": self.config.client_id, "clientSecret": self.config.client_secret, "key": key,
        })
        return data

    def refresh(self, user_id, refresh_token):
        data, _ = self._request("/api/oauth/refreshToken", params={
            "clientId": self.config.client_id, "clientSecret": self.config.client_secret,
            "refreshToken": refresh_token, "userId": user_id,
        })
        return data

    def query(self, path, *, user_id, access_token, body):
        headers = {
            "clientId": self.config.client_id, "accessToken": access_token, "userId": str(user_id),
            "timestamp": str(time.time_ns() // 1_000_000), "nonce": str(secrets.randbelow(2**63 - 1) + 1),
        }
        signing = dict(headers, method="post", url=path)
        message = "&".join(f"{key}={signing[key]}" for key in sorted(signing))
        headers["sign"] = hmac.new(self.config.client_secret.encode(), message.encode(), hashlib.sha256).hexdigest()
        headers["Content-Type"] = "application/json"
        headers["Accept-Language"] = "zh_CN"
        return self._request(path, body=body, headers=headers)
