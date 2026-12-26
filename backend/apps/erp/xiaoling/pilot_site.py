"""Opt-in boundary for the isolated trial bundle, never the normal ERP deployment."""
import re

from django.conf import settings
from django.core.exceptions import ImproperlyConfigured
from django.http import JsonResponse
from django.utils.cache import patch_cache_control


def pilot_revision(marker, flag, database, hosts, *, secure):
    if flag is None and not marker.exists():
        return ""
    if flag != "1" or not marker.is_file():
        raise ImproperlyConfigured("小灵试点开关和打包版本必须同时存在")
    revision = marker.read_text(encoding="ascii").strip()
    if not re.fullmatch("[0-9a-f]{40}", revision):
        raise ImproperlyConfigured("小灵试点发布版本无效")
    if (database.get("ENGINE") != "django.db.backends.postgresql" or
            database.get("HOST") != "db" or database.get("NAME") != "xl_pilot" or
            database.get("USER") != "xl_pilot"):
        raise ImproperlyConfigured("小灵试点必须使用独立的测试库")
    if (not secure or len(hosts) != 1 or len(hosts[0]) > 253 or
            not re.fullmatch(r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}", hosts[0])):
        raise ImproperlyConfigured("试点需要单个专用域名、关闭调试、启用 HTTPS 跳转和安全 Cookie")
    return revision


# Only the ERP reads used to initialize a signed-in team session. In particular,
# callbacks, external integrations, admin and business mutations are not in scope.
READS = frozenset("/api/" + path + "/" for path in (
    "health", "auth/me", "sync/version", "warehouses", "products", "suppliers",
    "purchase-orders", "stock-balances", "stock-ledger", "orders", "shipments",
    "returns", "competitors", "competitor-snapshots", "stock-transfers",
    "replenishment-policies", "replenishment/recommendations",
))
LOGIN = {"/api/auth/token/", "/api/auth/token/refresh/", "/api/auth/owner/login/verify/"}


class PilotBoundary:
    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        path = request.path_info
        if (path.startswith("/api/xiaoling/") or
                (request.method in {"GET", "HEAD"} and path in READS) or
                (request.method == "POST" and path in LOGIN)):
            response = self.get_response(request)
        else:
            response = JsonResponse({"detail": "小灵试点站不开放此操作"}, status=403)
        patch_cache_control(response, private=True, no_store=True)
        if path == "/api/health/" and response.status_code == 200:
            response["X-Xiaoling-Pilot"] = settings.XIAOLING_PILOT_REVISION
            response["X-Xiaoling-Mode"] = "prompt-only"
        return response
