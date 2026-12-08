import os
import json
from datetime import datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import TestCase
from rest_framework.test import APIClient

from apps.erp.models import Membership, Organization


class FeishuTeamTest(TestCase):
    def setUp(self):
        cache.clear()
        self.user = get_user_model().objects.create_user(username='test-feishu-member')
        self.org = Organization.objects.create(name='Test team', slug=settings.INTERNAL_ORGANIZATION_SLUG)
        self.member = Membership.objects.create(user=self.user, organization=self.org, role=Membership.Role.VIEWER)
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    @patch('apps.erp.feishu_team.cache')
    @patch('apps.erp.feishu_team.bridge')
    def test_unreadable_cache_does_not_hide_the_task_ledger(self, bridge, report_cache):
        report_cache.get.side_effect = PermissionError('unreadable cache')
        report_cache.set.side_effect = PermissionError('unwritable cache')
        bridge.return_value = {'body': {'ok': True, 'source': {'recordCount': 2}}, 'snapshot': {}}
        result = self.client.get('/api/feishu-team/tasks/')
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.data['source']['recordCount'], 2)
        self.assertIsNone(bridge.call_args.kwargs['snapshot'])

    @patch('apps.erp.feishu_team.subprocess.run')
    def test_reports_use_server_credential_without_reading_provider_in_test(self, node):
        node.return_value.stdout = json.dumps({'ok': True, 'result': {'body': {'ok': True}, 'snapshot': {}}})
        with TemporaryDirectory() as directory:
            Path(directory, 'feishu-team.json').write_text(json.dumps({
                'FEISHU_APP_ID': 'test-app',
                'FEISHU_APP_SECRET': 'test-only',
                'FEISHU_TASKSTATS_APP_TOKEN': 'test-base',
                'FEISHU_TASKSTATS_TABLE_ID': 'tblFixture',
            }), encoding='utf-8')
            with patch.dict(os.environ, {'CREDENTIALS_DIRECTORY': directory}):
                result = self.client.get('/api/feishu-team/tasks/?fresh=1')
        self.assertEqual(result.status_code, 200, result.data)
        environment = node.call_args.kwargs['env']
        self.assertEqual(environment['FEISHU_APP_ID'], 'test-app')
        self.assertEqual(environment['FEISHU_TASKSTATS_TABLE_ID'], 'tblFixture')
        self.assertNotIn('CREDENTIALS_DIRECTORY', environment)
        self.assertNotIn('test-only', json.dumps(result.data))

    @patch('apps.erp.feishu_team.bridge')
    def test_task_report_keeps_safe_permission_diagnostics(self, bridge):
        bridge.return_value = {
            'body': {'ok': False, 'detail': '读取受限', 'source': {'native': {'state': 'restricted'}}},
            'snapshot': {'at': 1, 'tasks': []}, 'changed': True, 'status': 403,
        }
        result = self.client.get('/api/feishu-team/tasks/person/?id=fixture')
        self.assertEqual(result.status_code, 403)
        self.assertEqual(result.data['source']['native']['state'], 'restricted')
        self.assertEqual(result['Cache-Control'], 'private, no-store')

    def test_members_can_read_team_reports_but_need_a_separate_publish_grant(self):
        with patch('apps.erp.feishu_team.bridge', return_value={'body': {'ok': True}, 'snapshot': {}}) as fake:
            result = self.client.get('/api/feishu-team/tasks/person/?id=fixture')
        self.assertEqual(result.status_code, 200, result.data)
        self.assertEqual(fake.call_args.args[0], 'task-person')
        self.assertEqual(result['Cache-Control'], 'private, no-store')
        with patch('apps.erp.feishu_team.bridge', return_value={'matrix': []}) as fake:
            result = self.client.get('/api/feishu-team/attendance/?from=2024-01-01&to=2024-01-31')
        self.assertEqual(result.status_code, 200, result.data)
        self.assertEqual(fake.call_args.args[0], 'attendance')
        self.assertEqual(self.client.post('/api/feishu-team/attendance/publish-preview/', {}).status_code, 403)
        self.member.role = Membership.Role.ADMIN
        self.member.save(update_fields=['role'])
        self.assertEqual(self.client.post('/api/feishu-team/attendance/publish/', {}).status_code, 403)
        self.client.force_authenticate(None)
        self.assertEqual(self.client.get('/api/feishu-team/tasks/').status_code, 401)

    @patch('apps.erp.feishu_team.datetime')
    @patch('apps.erp.feishu_team.bridge')
    def test_month_range_uses_beijing_day_for_both_reports(self, bridge, clock):
        clock.now.side_effect = lambda zone: datetime(2026, 12, 6, 18, tzinfo=timezone.utc).astimezone(zone)
        bridge.side_effect = [
            {'body': {'ok': True}, 'snapshot': {}},
            {'matrix': [], 'roster': {'members': []}},
        ]
        query = {'from': '2026-12-01', 'to': '2026-12-06', 'preset': 'thisMonth'}
        tasks = self.client.get('/api/feishu-team/tasks/', query)
        self.assertEqual(tasks.data['today'], '2026-12-07')
        self.assertEqual(bridge.call_args.kwargs['params']['to'], '2026-12-07')
        attendance = self.client.get('/api/feishu-team/attendance/', query)
        self.assertEqual(attendance.status_code, 200)
        self.assertEqual(bridge.call_args.kwargs['to'], '2026-12-07')
        self.assertNotIn('roster', attendance.data)

    @patch.dict(os.environ, {'FEISHU_ATTENDANCE_BITABLE_APP_TOKEN': 'fixture', 'FEISHU_ATTENDANCE_TABLE_ID': 'tblFixture'})
    @patch('apps.erp.feishu_team.bridge')
    def test_publish_requires_the_same_report_and_one_confirmation(self, fake):
        self.member.permissions = ['feishu_attendance_publish']
        self.member.save(update_fields=['permissions'])
        draft = {'from': '2024-01-01', 'to': '2024-01-02', 'rows': [{
            'name': '示例', 'department': '', 'present': 1, 'absence': 0, 'hours': 8,
            'rate': 1, 'missing': 0, 'remedies': 0, 'outing': 0, 'leave': 0,
        }]}
        fake.side_effect = [{'title': '样例表', 'previous_count': 2, 'snapshot': 'revision'}, {'count': 1}]
        preview = self.client.post('/api/feishu-team/attendance/publish-preview/', draft, format='json')
        self.assertEqual(preview.status_code, 200, preview.data)
        self.assertEqual(preview.data['previous_count'], 2)
        self.assertNotIn('snapshot', preview.data)
        confirmation = preview.data['confirmation']
        publish = '/api/feishu-team/attendance/publish/'
        self.assertEqual(self.client.post(publish, {**draft, 'confirmation': 'invalid'}, format='json').status_code, 400)
        self.assertEqual(self.client.post(publish, {**draft, 'to': '2024-01-03', 'confirmation': confirmation}, format='json').status_code, 400)
        self.assertEqual(fake.call_count, 1)
        confirmed = {**draft, 'confirmation': confirmation}
        self.assertEqual(self.client.post(publish, confirmed, format='json').status_code, 200)
        self.assertEqual(fake.call_args.kwargs['snapshot'], 'revision')
        self.assertEqual(self.client.post(publish, confirmed, format='json').status_code, 400)
        self.assertEqual(fake.call_count, 2)
