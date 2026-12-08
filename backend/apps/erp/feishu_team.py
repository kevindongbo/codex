import hashlib
import json
import logging
import os
import subprocess
import uuid
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from django.core import signing
from django.core.cache import cache
from django.db import transaction
from rest_framework import serializers
from rest_framework.exceptions import APIException, PermissionDenied, ValidationError
from rest_framework.response import Response
from rest_framework.views import APIView

from .feishu_settings import FEISHU_ENV, FeishuConfigError, load_feishu_config, require_app, require_task_table
from .models import Organization
from .permissions import is_owner, request_organization, user_has_capability
from .single_tenant import active_internal_membership


BRIDGE = Path(__file__).with_name('feishu_node') / 'main.mjs'
CONFIRMATION_SALT = 'erp.feishu-team.publish'
BEIJING = ZoneInfo('Asia/Shanghai')
logger = logging.getLogger(__name__)


class FeishuServiceError(APIException):
    status_code = 502


def read_cache(key):
    try:
        return cache.get(key)
    except OSError:
        logger.warning('Feishu report cache could not be read')
        return None


def write_cache(key, value, timeout=60):
    try:
        cache.set(key, value, timeout=timeout)
    except OSError:
        logger.warning('Feishu report cache could not be written')


def save_task_snapshot(key, snapshot):
    latest = read_cache(key) or {}
    if latest.get('at', 0) > snapshot.get('at', 0):
        return
    if latest.get('at') == snapshot.get('at'):
        details = {task['id']: task['detail'] for task in latest.get('tasks', []) if task.get('detail')}
        for task in snapshot.get('tasks', []):
            saved = details.get(task['id']) or {}
            current = task.get('detail') or {}
            priority = (current.get('checkedAt', 0), current.get('result') == 'restricted')
            if (saved.get('checkedAt', 0), saved.get('result') == 'restricted') > priority:
                task['detail'] = saved
        snapshot['detailPausedUntil'] = max(snapshot.get('detailPausedUntil', 0), latest.get('detailPausedUntil', 0))
    write_cache(key, snapshot, timeout=1800)


def runtime_config():
    try:
        return load_feishu_config()
    except FeishuConfigError as error:
        raise ValidationError(str(error)) from error


def bridge(action, **payload):
    config = runtime_config()
    try:
        require_app(config)
        if action in {'task-overview', 'task-person'}:
            require_task_table(config)
    except FeishuConfigError as error:
        raise ValidationError(str(error)) from error
    env = {name: os.environ[name] for name in ('PATH', 'SystemRoot') if name in os.environ}
    env.update(config)
    env['TZ'] = 'Asia/Shanghai'
    try:
        output = subprocess.run(
            [os.environ.get('DONGBO_FEISHU_NODE', 'node'), str(BRIDGE)],
            input=json.dumps({'action': action, 'payload': payload}), capture_output=True,
            encoding='utf-8', env=env, timeout=24, check=True,
        )
        result = json.loads(output.stdout)
    except (OSError, subprocess.SubprocessError, ValueError) as error:
        logger.warning('Feishu bridge failed: operation=%s error_type=%s', action, type(error).__name__)
        if action == 'publish':
            message = '考勤发布未获确认，请先核对目标表再重试'
        elif isinstance(error, subprocess.TimeoutExpired):
            message = '飞书请求超时，请缩短查询区间或请管理员检查服务器连接'
        else:
            message = '服务器无法运行飞书服务，请管理员检查 Node.js 和 ERP 服务日志'
        raise FeishuServiceError(message) from error
    if not result.get('ok'):
        message = result.get('message', '飞书接口调用失败')
        if result.get('denied'):
            raise PermissionDenied(message)
        if result.get('code') in {'credentials', 'target', 'changed'}:
            raise ValidationError(message)
        raise FeishuServiceError(message)
    return result['result']


def date_range(data, *, required=False):
    days = {}
    for key in ('from', 'to'):
        value = data.get(key)
        if value in (None, '') and not required:
            continue
        try:
            parsed = date.fromisoformat(value)
            if parsed.isoformat() != value:
                raise ValueError
        except (TypeError, ValueError):
            raise ValidationError('请输入有效的起止日期') from None
        days[key] = parsed
    if len(days) == 2 and days['from'] > days['to']:
        raise ValidationError('结束日期不能早于开始日期')
    return {name: value.isoformat() for name, value in days.items()}


def report_clock():
    now = datetime.now(BEIJING)
    return {'today': now.date().isoformat(), 'serverNow': int(now.timestamp() * 1000)}


def report_range(data, today, *, required=False):
    first = today.replace(day=1)
    if data.get('preset') == 'thisMonth':
        return {'from': first.isoformat(), 'to': today.isoformat()}
    if data.get('preset') == 'lastMonth':
        last = first - timedelta(days=1)
        return {'from': last.replace(day=1).isoformat(), 'to': last.isoformat()}
    return date_range(data, required=required)


def publish_permission(request, membership):
    return is_owner(request.user) or bool(
        membership and 'feishu_attendance_publish' in (membership.permissions or [])
    )


def target_configured():
    return all(os.environ.get(name) for name in ('FEISHU_ATTENDANCE_BITABLE_APP_TOKEN', 'FEISHU_ATTENDANCE_TABLE_ID'))


class TeamView(APIView):
    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        self.organization = request_organization(request)
        self.membership = active_internal_membership(request.user)

    def finalize_response(self, request, response, *args, **kwargs):
        response = super().finalize_response(request, response, *args, **kwargs)
        response['Cache-Control'] = 'private, no-store'
        return response

    def cache_key(self, purpose):
        config = runtime_config()
        values = [str(self.organization.pk), purpose, *(config.get(name, '') for name in FEISHU_ENV)]
        return 'feishu-team:' + hashlib.sha256(json.dumps(values).encode()).hexdigest()


class StatusView(TeamView):
    def get(self, request):
        return Response({
            'importExport': user_has_capability(request.user, self.membership, 'data'),
            'publish': publish_permission(request, self.membership),
            **report_clock(),
        })


class TaskView(TeamView):
    person_detail = False

    def get(self, request):
        day = datetime.now(BEIJING).date()
        params = report_range(request.query_params, day)
        for key in ('person', 'group', 'id'):
            value = request.query_params.get(key, '')
            if len(value) > 160:
                raise ValidationError('筛选项无效')
            params[key] = value
        if self.person_detail and not params['id']:
            raise ValidationError('请选择成员')
        if self.person_detail:
            for key in ('as_of', 'read_at'):
                value = request.query_params.get(key, '')
                if value and value.isascii() and value.isdecimal() and len(value) <= 15:
                    params[key] = value
        if request.query_params.get('fresh') == '1':
            params['fresh'] = '1'
        if request.query_params.get('evidence') == '1':
            params['evidence'] = '1'
        key = self.cache_key('tasks:ledger-and-native-v1')
        snapshot = read_cache(key)
        result = bridge('task-person' if self.person_detail else 'task-overview', params=params, snapshot=snapshot)
        if result.get('changed', snapshot is None):
            save_task_snapshot(key, result['snapshot'])
        return Response({**result['body'], **report_clock()}, status=result.get('status', 200))


class AttendanceView(TeamView):
    def get(self, request):
        day = datetime.now(BEIJING).date()
        dates = report_range(request.query_params, day, required=True)
        start, end = (date.fromisoformat(dates[name]) for name in ('from', 'to'))
        if end > day:
            raise ValidationError('考勤结束日期不能晚于北京时间今天')
        if (end - start).days >= 93:
            raise ValidationError('考勤一次最多查询 93 天，请缩小区间')
        key = self.cache_key(f"attendance:daily-v4:{dates['from']}:{dates['to']}")
        force = request.query_params.get('fresh') == '1'
        result = None if force else read_cache(key)
        if result is None:
            roster_key = self.cache_key('attendance:roster-v1')
            result = bridge('attendance', roster=read_cache(roster_key), **dates)
            roster = result.pop('roster', None)
            if roster is not None:
                write_cache(roster_key, roster, timeout=180)
            write_cache(key, result, timeout=30 if end == day else 120)
        return Response({'ok': True, **result, **report_clock()})


class AttendanceRow(serializers.Serializer):
    name = serializers.CharField(max_length=120)
    department = serializers.CharField(max_length=120, allow_blank=True)
    present = serializers.FloatField(min_value=0, max_value=100000)
    absence = serializers.FloatField(min_value=0, max_value=100000)
    hours = serializers.FloatField(min_value=0, max_value=100000)
    rate = serializers.FloatField(min_value=0, max_value=1, allow_null=True)
    missing = serializers.FloatField(min_value=0, max_value=100000)
    remedies = serializers.FloatField(min_value=0, max_value=100000)
    outing = serializers.FloatField(min_value=0, max_value=100000)
    leave = serializers.FloatField(min_value=0, max_value=100000)


class PublishView(TeamView):
    preview = False

    def post(self, request):
        if not publish_permission(request, self.membership):
            raise PermissionDenied('当前账号没有发布考勤到飞书的权限')
        if not target_configured():
            raise ValidationError('请先配置用于发布考勤的专用飞书表格')
        if not isinstance(request.data, dict):
            raise ValidationError('发布内容格式无效')
        dates = date_range(request.data, required=True)
        if date.fromisoformat(dates['to']) > datetime.now(BEIJING).date():
            raise ValidationError('发布区间不能包含未来日期')
        rows = AttendanceRow(data=request.data.get('rows'), many=True, allow_empty=False, max_length=500)
        rows.is_valid(raise_exception=True)
        payload = {**dates, 'rows': rows.validated_data}
        try:
            encoded = json.dumps(payload, ensure_ascii=True, sort_keys=True, allow_nan=False).encode()
        except ValueError:
            raise ValidationError('考勤数据中有非法数值') from None
        binding = {
            'user': str(request.user.pk), 'organization': str(self.organization.pk),
            'report': hashlib.sha256(encoded).hexdigest(),
        }
        if self.preview:
            result = bridge('publish-preview')
            confirmation = signing.dumps(
                {**binding, 'snapshot': result['snapshot'], 'nonce': uuid.uuid4().hex}, salt=CONFIRMATION_SALT,
            )
            return Response({**dates, 'title': result['title'], 'count': len(rows.validated_data),
                             'previous_count': result['previous_count'], 'confirmation': confirmation})
        try:
            confirmation = signing.loads(request.data.get('confirmation', ''), salt=CONFIRMATION_SALT, max_age=300)
        except (signing.BadSignature, TypeError):
            raise ValidationError('发布确认已失效，请重新预览') from None
        if any(confirmation.get(key) != value for key, value in binding.items()):
            raise ValidationError('考勤内容或账号已变化，请重新预览')
        with transaction.atomic():
            Organization.objects.select_for_update().get(pk=self.organization.pk)
            key = self.cache_key('publication:' + confirmation['nonce'])
            if cache.get(key):
                raise ValidationError('这次确认已使用，请核对目标表后重新预览')
            cache.set(key, True, timeout=600)
            result = bridge('publish', **payload, snapshot=confirmation['snapshot'])
        return Response({'ok': True, **result})
