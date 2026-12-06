"""Server-side Feishu configuration and the ECS setup entry point."""

import argparse
import getpass
import json
import os
import re
import subprocess
import tempfile
import warnings
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


APP_KEYS = ('FEISHU_APP_ID', 'FEISHU_APP_SECRET')
TASK_KEYS = ('FEISHU_TASKSTATS_APP_TOKEN', 'FEISHU_TASKSTATS_TABLE_ID')
PUBLISH_KEYS = ('FEISHU_ATTENDANCE_BITABLE_APP_TOKEN', 'FEISHU_ATTENDANCE_TABLE_ID')
CREDENTIAL_KEYS = APP_KEYS + TASK_KEYS
FEISHU_ENV = CREDENTIAL_KEYS + ('BITABLE_APP_TOKEN',) + PUBLISH_KEYS
CREDENTIAL_NAME = 'feishu-team.json'
CREDENTIAL_STORE = Path('/etc/dongbo-erp') / CREDENTIAL_NAME
UNIT_DIRECTORY = Path('/etc/systemd/system')
PROC_DIRECTORY = Path('/proc')
TOKEN_ENDPOINT = 'https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal'
IDENTIFIER = re.compile(r'[A-Za-z0-9_-]{1,128}')


class FeishuConfigError(ValueError):
    pass


def configured_values(values, keys):
    return {key: values[key].strip() for key in keys
            if isinstance(values.get(key), str) and values[key].strip()}


def read_credential(path):
    try:
        data = json.loads(path.read_text(encoding='utf-8'))
    except FileNotFoundError:
        return {}
    except (OSError, ValueError) as error:
        raise FeishuConfigError('ERP 无法读取飞书专用凭据，请检查服务配置。') from error
    if not isinstance(data, dict):
        raise FeishuConfigError('飞书专用凭据格式无效，请重新配置。')
    return configured_values(data, CREDENTIAL_KEYS)


def load_feishu_config(environ=None):
    if environ is None:
        environ = os.environ
    values = configured_values(environ, FEISHU_ENV)
    if environ.get('CREDENTIALS_DIRECTORY'):
        values.update(read_credential(Path(environ['CREDENTIALS_DIRECTORY']) / CREDENTIAL_NAME))
    if 'FEISHU_TASKSTATS_APP_TOKEN' not in values and values.get('BITABLE_APP_TOKEN'):
        values['FEISHU_TASKSTATS_APP_TOKEN'] = values['BITABLE_APP_TOKEN']
    return values


def require_app(values):
    if not all(values.get(key) for key in APP_KEYS):
        raise FeishuConfigError('ERP 服务尚未加载飞书应用的 App ID 和 App Secret，请在服务器运行飞书配置部署。')


def require_task_table(values):
    if not all(values.get(key) for key in TASK_KEYS):
        raise FeishuConfigError('任务明细来源未配置，请在服务器配置任务多维表格和数据表。')


def task_table_from_link(link):
    try:
        url = urlsplit(link.strip())
        hostname = url.hostname or ''
        segments = url.path.strip('/').split('/')
        table_ids = parse_qs(url.query).get('table', [])
        if (url.scheme == 'https' and (hostname == 'feishu.cn' or hostname.endswith('.feishu.cn'))
                and not url.username and not url.password and len(segments) == 2 and segments[0] == 'base'
                and IDENTIFIER.fullmatch(segments[1]) and len(table_ids) == 1
                and table_ids[0].startswith('tbl') and IDENTIFIER.fullmatch(table_ids[0])):
            return dict(zip(TASK_KEYS, (segments[1], table_ids[0])))
    except ValueError:
        pass
    raise FeishuConfigError('请使用任务明细的飞书 Base 直链，链接必须包含 /base/ 和 table=。')


def hidden_input(prompt):
    with warnings.catch_warnings():
        warnings.simplefilter('error', getpass.GetPassWarning)
        return getpass.getpass(prompt).strip()


def complete_config(values):
    candidate = configured_values(values, CREDENTIAL_KEYS)
    for key, label in zip(APP_KEYS, ('App ID', 'App Secret')):
        if not candidate.get(key):
            candidate[key] = hidden_input(f'飞书自建应用 {label}（输入不显示）: ')
    require_app(candidate)
    if not all(candidate.get(key) for key in TASK_KEYS):
        link = hidden_input('任务明细 Base 直链（输入不显示，直接回车可分别填写标识）: ')
        if link:
            candidate.update(task_table_from_link(link))
        else:
            for key, label in zip(TASK_KEYS, ('任务 Base 的 app_token', '任务明细的 table_id')):
                value = hidden_input(f'{label}（输入不显示，回车沿用已配置值）: ')
                if value:
                    candidate[key] = value
    require_task_table(candidate)
    if not all(IDENTIFIER.fullmatch(candidate[key]) for key in TASK_KEYS):
        raise FeishuConfigError('任务 Base 或数据表标识无效。')
    return candidate


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def verify_app_identity(values):
    body = json.dumps({'app_id': values[APP_KEYS[0]], 'app_secret': values[APP_KEYS[1]]}).encode()
    request = Request(TOKEN_ENDPOINT, data=body, headers={'Content-Type': 'application/json; charset=utf-8'})
    try:
        with build_opener(NoRedirect()).open(request, timeout=12) as response:
            result = json.load(response)
    except HTTPError as error:
        raise FeishuConfigError(f'飞书应用鉴权失败（HTTP {error.code}）。') from None
    except (URLError, OSError, ValueError) as error:
        raise FeishuConfigError('无法完成飞书应用鉴权，请检查 ECS 到飞书开放平台的连接。') from error
    if not isinstance(result, dict) or result.get('code') != 0 or not result.get('tenant_access_token'):
        code = result.get('code') if isinstance(result, dict) else None
        suffix = f'（飞书错误码 {code}）' if type(code) is int else ''
        raise FeishuConfigError(f'飞书应用鉴权未通过{suffix}，请核对同一自建应用的 App ID 和 App Secret。')


def service_environment(unit):
    process = subprocess.run(
        ['systemctl', 'show', '--property=MainPID', '--value', unit],
        check=True, capture_output=True, text=True, timeout=10,
    )
    pid = process.stdout.strip()
    if not re.fullmatch(r'[1-9][0-9]*', pid):
        raise FeishuConfigError('ERP 服务没有运行，无法检查其飞书配置。')
    process_directory = PROC_DIRECTORY / pid
    names = {name.encode() for name in (*FEISHU_ENV, 'CREDENTIALS_DIRECTORY')}
    values = {}
    for item in (process_directory / 'environ').read_bytes().split(b'\0'):
        key, separator, value = item.partition(b'=')
        if separator and key in names:
            values[key.decode()] = value.decode('utf-8', errors='replace')
    directory = values.get('CREDENTIALS_DIRECTORY')
    if directory:
        if not directory.startswith('/'):
            raise FeishuConfigError('ERP 服务的专用凭据路径无效。')
        # systemd can mount credentials in the service's own mount namespace.
        values['CREDENTIALS_DIRECTORY'] = str(process_directory / 'root' / directory.lstrip('/'))
    return values


def atomic_write(path, content, mode):
    filename = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as target:
            filename = Path(target.name)
            os.fchmod(target.fileno(), mode)
            target.write(content)
            target.flush()
            os.fsync(target.fileno())
        os.replace(filename, path)
    finally:
        if filename is not None:
            filename.unlink(missing_ok=True)


def install_credential(unit, values):
    CREDENTIAL_STORE.parent.mkdir(mode=0o700, exist_ok=True)
    directory = CREDENTIAL_STORE.parent.stat()
    if CREDENTIAL_STORE.parent.is_symlink() or directory.st_uid != 0 or directory.st_mode & 0o022:
        raise FeishuConfigError('飞书凭据目录权限不安全，请核对目录归属和写权限。')
    drop_in = UNIT_DIRECTORY / f'{unit}.d' / '50-dongbo-feishu-team.conf'
    drop_in.parent.mkdir(mode=0o755, exist_ok=True)
    atomic_write(CREDENTIAL_STORE, (json.dumps(values) + '\n').encode(), 0o600)
    atomic_write(drop_in, f'[Service]\nLoadCredential={CREDENTIAL_NAME}:{CREDENTIAL_STORE}\n'.encode(), 0o644)
    subprocess.run(['systemctl', 'daemon-reload'], check=True, capture_output=True, timeout=15)


def main():
    parser = argparse.ArgumentParser(description='Configure Feishu Team for the ERP service')
    parser.add_argument('mode', choices=('configure', 'check-service', 'reconfigure'))
    parser.add_argument('--service', default='dongbo-erp.service')
    options = parser.parse_args()
    if not hasattr(os, 'geteuid') or os.geteuid() != 0 or not re.fullmatch(r'[A-Za-z0-9_.@-]+\.service', options.service):
        parser.error('在 ECS 上以 root 运行，并指定有效的 ERP 服务名。')
    try:
        current = {} if options.mode == 'reconfigure' else load_feishu_config(service_environment(options.service))
        if options.mode == 'check-service':
            require_app(current)
            require_task_table(current)
            print('ERP Feishu configuration loaded by service.')
            return
        if options.mode == 'configure':
            current.update(read_credential(CREDENTIAL_STORE))
        candidate = complete_config(current)
        verify_app_identity(candidate)
        install_credential(options.service, candidate)
        print('Feishu application authentication verified. ERP credential source configured.')
    except FeishuConfigError as error:
        parser.exit(1, f'{error}\n')
    except (EOFError, KeyboardInterrupt, getpass.GetPassWarning):
        parser.exit(1, '飞书配置已中止，请在阿里云交互终端中重新执行。\n')
    except (OSError, subprocess.SubprocessError):
        parser.exit(1, '无法检查或配置 ERP 服务，请检查 systemd 服务和文件权限。\n')


if __name__ == '__main__':
    main()
