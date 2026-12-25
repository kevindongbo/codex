import django.db.models.deletion
import uuid
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('xiaoling', '0008_import_report'),
    ]

    operations = [
        migrations.CreateModel(
            name='RunAssessment',
            fields=[
                ('id', models.UUIDField(default=uuid.uuid4, editable=False, primary_key=True, serialize=False)),
                ('created_at', models.DateTimeField(auto_now_add=True)),
                ('updated_at', models.DateTimeField(auto_now=True)),
                ('version', models.PositiveIntegerField(default=1)),
                ('hit', models.BooleanField()),
                ('correct', models.BooleanField(null=True)),
                ('unsupported_claims', models.PositiveSmallIntegerField(null=True)),
                ('run', models.OneToOneField(on_delete=django.db.models.deletion.CASCADE, related_name='assessment', to='xiaoling.skillrun')),
            ],
            options={
                'abstract': False,
            },
        ),
    ]
