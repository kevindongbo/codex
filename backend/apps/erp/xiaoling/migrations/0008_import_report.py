from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('xiaoling', '0007_knowledge_imports'),
    ]

    operations = [
        migrations.AddField(
            model_name='importbatch',
            name='report',
            field=models.JSONField(default=dict),
        ),
    ]
