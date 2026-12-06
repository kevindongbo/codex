import io
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from apps.erp import feishu_settings as config


class FeishuSettingsTests(TestCase):
    def test_credential_overrides_only_managed_keys_and_legacy_base_still_works(self):
        with TemporaryDirectory() as directory:
            path = Path(directory, config.CREDENTIAL_NAME)
            path.write_text(json.dumps({
                'FEISHU_APP_SECRET': 'stored-fixture',
                'FEISHU_ATTENDANCE_TABLE_ID': 'wrong-publisher-fixture',
                'OTHER_SETTING': 'ignored-fixture',
            }), encoding='utf-8')
            data = config.load_feishu_config({
                'CREDENTIALS_DIRECTORY': directory, 'FEISHU_APP_ID': 'fixture-app',
                'FEISHU_APP_SECRET': 'old-fixture', 'BITABLE_APP_TOKEN': 'legacy-fixture',
                'FEISHU_ATTENDANCE_TABLE_ID': 'tblPublisherFixture',
            })
        self.assertEqual(data['FEISHU_APP_SECRET'], 'stored-fixture')
        self.assertEqual(data['FEISHU_TASKSTATS_APP_TOKEN'], 'legacy-fixture')
        self.assertEqual(data['FEISHU_ATTENDANCE_TABLE_ID'], 'tblPublisherFixture')
        self.assertNotIn('OTHER_SETTING', data)

    def test_deploy_reads_credentials_from_the_service_mount_namespace(self):
        with TemporaryDirectory() as directory:
            proc_directory = Path(directory)
            process = proc_directory / '42'
            credential_dir = process / 'root' / 'run' / 'credentials' / 'dongbo-erp.service'
            credential_dir.mkdir(parents=True)
            (credential_dir / config.CREDENTIAL_NAME).write_text(json.dumps({
                'FEISHU_APP_SECRET': 'service-fixture',
            }), encoding='utf-8')
            (process / 'environ').write_bytes(
                b'CREDENTIALS_DIRECTORY=/run/credentials/dongbo-erp.service\0'
                b'FEISHU_APP_ID=fixture-app\0UNRELATED=ignored-fixture\0'
            )
            with patch.object(config, 'PROC_DIRECTORY', proc_directory), patch.object(config.subprocess, 'run') as run:
                run.return_value.stdout = '42\n'
                environment = config.service_environment('dongbo-erp.service')
                data = config.load_feishu_config(environment)
        self.assertNotIn('UNRELATED', environment)
        self.assertEqual(data, {'FEISHU_APP_ID': 'fixture-app', 'FEISHU_APP_SECRET': 'service-fixture'})

    def test_prompt_reuses_existing_app_and_collects_task_source(self):
        values = {'FEISHU_APP_ID': 'fixture-app', 'FEISHU_APP_SECRET': 'fixture-secret'}
        with patch.object(config, 'hidden_input', return_value='https://org.feishu.cn/base/fixture?table=tblFixture') as prompt:
            actual = config.complete_config(values)
        self.assertEqual(prompt.call_count, 1)
        self.assertEqual(actual['FEISHU_TASKSTATS_APP_TOKEN'], 'fixture')
        self.assertEqual(actual['FEISHU_TASKSTATS_TABLE_ID'], 'tblFixture')

    def test_base_link_rejects_lookalike_hosts_and_unselected_tables(self):
        for link in ('https://feishu.cn.example.com/base/fixture?table=tblFixture',
                     'https://org.feishu.cn/base/fixture',
                     'https://org.feishu.cn/wiki/fixture?table=tblFixture'):
            with self.subTest(link=link), self.assertRaises(config.FeishuConfigError):
                config.task_table_from_link(link)

    def test_token_preflight_only_calls_auth_and_does_not_return_token(self):
        values = {'FEISHU_APP_ID': 'fixture-app', 'FEISHU_APP_SECRET': 'fixture-secret'}
        with patch.object(config, 'build_opener') as http:
            open_request = http.return_value.open
            open_request.return_value = io.BytesIO(b'{"code":0,"tenant_access_token":"test-only"}')
            self.assertIsNone(config.verify_app_identity(values))
        request = open_request.call_args.args[0]
        self.assertEqual(request.full_url, config.TOKEN_ENDPOINT)
        self.assertEqual(json.loads(request.data), {'app_id': 'fixture-app', 'app_secret': 'fixture-secret'})
        self.assertEqual(open_request.call_count, 1)

    def test_provider_rejection_reports_code_without_raw_provider_message(self):
        values = {'FEISHU_APP_ID': 'fixture-app', 'FEISHU_APP_SECRET': 'fixture-secret'}
        with patch.object(config, 'build_opener') as http:
            http.return_value.open.return_value = io.BytesIO(b'{"code":10014,"msg":"private-fixture"}')
            with self.assertRaises(config.FeishuConfigError) as rejection:
                config.verify_app_identity(values)
        self.assertIn('10014', str(rejection.exception))
        self.assertNotIn('private-fixture', str(rejection.exception))
