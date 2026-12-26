"""Private, in-memory browser transport. Only an ephemeral PostgreSQL cluster is accepted."""
import json
import os
import sys
from contextlib import redirect_stdout
from io import StringIO
from unittest.mock import patch

from xiaoling_postgres import cluster, setup


def serve():
    from django.conf import settings
    from django.contrib.auth import get_user_model
    from django.core.management import call_command
    from django.test import Client, override_settings
    from apps.erp.models import AIInvocationLog, PurchaseOrder, StockLedger
    from apps.erp.xiaoling.models import SkillGrant, SkillRun

    with override_settings(
        DEBUG=False, SECURE_SSL_REDIRECT=True, SECURE_HSTS_SECONDS=300,
        XIAOLING_PILOT_REVISION="c" * 40, OWNER_EMAIL_VERIFICATION_REQUIRED=False,
        EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend",
        MIDDLEWARE=[*settings.MIDDLEWARE, "apps.erp.xiaoling.pilot_site.PilotBoundary"],
    ), patch("apps.erp.xiaoling.responses.post", side_effect=AssertionError("Unexpected model call")) as model:
        call_command("migrate", interactive=False, verbosity=0)
        users = get_user_model().objects
        users.create_user(username="trial-owner", is_superuser=True)
        call_command("bootstrap_xiaoling_pilot", members=2, stdout=StringIO())
        call_command("check_xiaoling_pilot", stage="before", stdout=StringIO())
        credentials = json.loads(sys.stdin.readline())
        for user in users.all():
            user.set_password(credentials.pop(user.username))
            user.save(update_fields=["password"])
        print('{"ready": true}', flush=True)
        for line in sys.stdin:
            req = json.loads(line)
            if "audit" in req:
                report = StringIO()
                call_command("check_xiaoling_pilot", stage=req["audit"], stdout=report)
                print(report.getvalue().strip(), flush=True)
                continue
            if req.get("finish"):
                print(json.dumps({
                    "models": model.call_count, "usage": AIInvocationLog.objects.count(),
                    "purchases": PurchaseOrder.objects.count(), "stock": StockLedger.objects.count(),
                    "grants": SkillGrant.objects.count(), "runs": SkillRun.objects.count(),
                }), flush=True)
                break
            # No stored cookies, forced login or auth injection. Forward just what
            # team.js supplied, through the real ERP views and JWT authentication.
            response = Client().generic(
                req["method"], req["path"], data=req["body"] or "", content_type="application/json",
                HTTP_AUTHORIZATION=req.get("auth", ""), HTTP_X_ORGANIZATION_ID=req.get("org", ""),
                HTTP_X_FORWARDED_PROTO="https",
            )
            print(json.dumps({"status": response.status_code, "body": response.content.decode(),
                              "headers": dict(response.items())}), flush=True)


if __name__ == "__main__":
    os.environ.pop("XIAOLING_PILOT", None)
    with cluster() as (_, environment, _):
        with redirect_stdout(sys.stderr):
            setup(environment)
        from django.db import connections
        try:
            serve()
        finally:
            connections.close_all()
