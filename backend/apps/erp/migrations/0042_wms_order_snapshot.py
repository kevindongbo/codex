from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("erp", "0041_wms_inventory")]

    operations = [
        migrations.AddField(
            model_name="wmswarehousebinding",
            name="order_snapshot",
            field=models.JSONField(blank=True, default=dict),
        ),
    ]
