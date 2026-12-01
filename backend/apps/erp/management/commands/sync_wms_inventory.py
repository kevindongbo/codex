from datetime import timedelta
import os

from django.core.management.base import BaseCommand, CommandError
from django.db.models import Max, Q
from django.utils import timezone

from ...wms_client import WmsConfig, WmsError
from ...wms_inventory import LEASE, pull_inventory
from ...wms_models import WmsWarehouseBinding


class Command(BaseCommand):
    help = "Process queued WMS inventory syncs and refresh due warehouse snapshots."

    def handle(self, *args, **options):
        bindings = WmsWarehouseBinding.objects.filter(enabled=True, warehouse__active=True)
        if not bindings.exists():
            return
        try:
            interval = int(os.getenv("JFWMS_SYNC_INTERVAL_MINUTES", "15"))
            if not 1 <= interval <= 1440:
                raise ValueError
            WmsConfig.from_environment()
        except ValueError:
            raise CommandError("JFWMS_SYNC_INTERVAL_MINUTES must be between 1 and 1440.") from None
        except WmsError as exc:
            raise CommandError(f"WMS configuration error: {exc.code}") from None
        now = timezone.now()
        due = now - timedelta(minutes=interval)
        bindings = bindings.annotate(last=Max("batches__created_at")).filter(
            Q(batches__status="queued") | Q(batches__status="running", batches__started_at__lte=now - LEASE)
            | Q(last__isnull=True) | Q(last__lte=due)
        ).distinct().order_by("pk")
        failures = 0
        for binding in bindings:
            try:
                batch = pull_inventory(binding.pk, source="scheduled")
            except WmsError as exc:
                if exc.code != "sync_running":
                    failures += 1
                    self.stderr.write(f"{binding.external_code}: {exc.code}")
            else:
                self.stdout.write(f"{binding.external_code}: {batch.row_count} rows, batch {batch.pk}")
        if failures:
            raise CommandError(f"{failures} WMS warehouse sync(s) failed.")
