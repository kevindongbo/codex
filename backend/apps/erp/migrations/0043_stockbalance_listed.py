from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("erp", "0042_wms_order_snapshot")]

    operations = [
        migrations.AddField(
            model_name="stockbalance",
            name="listed",
            field=models.BooleanField(default=True, db_default=True),
        ),
    ]
