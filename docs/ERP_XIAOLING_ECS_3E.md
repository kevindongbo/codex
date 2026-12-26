# 3E · 现有 ERP 服务器上的小灵隔离试点

**仅完成发布包和本机验证。尚未在阿里云创建容器、改动 Nginx、连接生产数据库或开放团队登录。** 只适用于已确认由宿主机 Nginx 提供 HTTPS 的 Linux ECS。不要在已有网站的机器上执行[独立主机方案](ERP_XIAOLING_PILOT_3E.md)中的 Compose 启动命令。

## 1 · 上传后只做预检

[同机试点候选提交 df348e9](https://github.com/kevindongbo/codex/commit/df348e91b0a71167225f335e9df56b716d4cb599)。在该版本的干净开发副本中以 Python 3.12 和 PyYAML 6 运行 `python scripts/prepare_xiaoling_pilot.py --nginx --output xiaoling-ecs-df348e9.tgz`。传到服务器的只有已校验的新包，不使用正式项目目录。此前独立包的 80/443 端口映射不适合本方案。

在 Workbench 文件管理中将新包上传到 `/root/`。执行下面的命令，保留打印的工作目录。命令只校验文件、在独立目录解包并读取宿主机状态。不启动容器或执行迁移，不接触线上 ERP 的配置文件。再次运行会使用另一个临时名称，不会覆盖已有目录。

```bash
(
  set -eu
  umask 077
  cd /root
  pkg=xiaoling-ecs-df348e9.tgz
  echo "310a31885859fd9ed80924980597bff4e29cedb8198a3d427ea401f5577219ad  $pkg" | sha256sum -c -
  dir=$(mktemp -d /root/xl-ecs.XXXXXX)
  tar -xzf "$pkg" -C "$dir"
  cd "$dir"
  pwd
  python3 -I -B pilot.py check
)
```

- 检查包括包内摘要、Nginx 工作进程组、本地 Docker 资源控制、可用内存及 Docker 文件系统空间、同名卷和网络、套接字目录以及 `compose config --quiet`。预检不需要域名和正式凭据。出现 `STOP` 时先排除问题，不清空数据或强行覆盖。`CHECK OK` 只表示可以继续核对部署条件。
- 使用全新的项目 `dongbo-xiaoling-ecs` 和独立命名卷，三个服务只连该项目的内部网络。没有宿主机端口映射。Caddy 绑定 `/run/dongbo-xiaoling-ecs/edge.sock`，通过仅授权给 root 和 Nginx 工作组的目录提供内部访问。只允许来自受信入口且协议为 HTTPS 的请求。套接字权限是信任边界，不能把请求头当作认证。保留原 ERP 登录和小灵的角色授权。
- 按小范围试用给 API、数据库、Caddy 分配 512、320、128 MiB 内存上限及 0.55、0.35、0.10 个 CPU。单进程 Gunicorn 两线程。三项合计是运行时限制，不能用它预估构建、一次性管理容器或正式业务高峰的总资源。需在业务低峰检查实际余量。同机试点与正式服务仍共享宿主机、磁盘及 Docker 引擎。

## 2 · 仅在确认维护时段后准备

核实正式站运行情况、可恢复备份和业务高峰。由运维确认专用测试域名、证书可用性、允许访问的网络、负责人和参与者。先审批将要使用的域名和试点环境。不复用正式域名、数据库、服务配置、账号或模型凭据。不要重启正式站或系统。不要上传含服务配置的截图。

在上一步打印的解包目录操作。由安全配置渠道只向本次进程注入 `XL_PILOT_HOST`、`XL_PILOT_DJANGO_SECRET`、`XL_PILOT_DB_PASSWORD` 和 `XL_PILOT_HSTS_SECONDS`。只使用两项相互独立的测试配置，不在命令历史、Git 或文件中保存值。域名为小写主机名，不含协议和端口。初始检查可用 `0`，确认主机能够持续提供 HTTPS 并获批后改成 `300`，仅本主机。限制访问 Docker 管理接口，不导出容器环境或展开后的配置。

| 操作 | 执行范围 |
| --- | --- |
| `python3 -I -B pilot.py plan` | 再次核验新项目。构建独立 API 镜像、拉取数据库及代理镜像、建立专用目录和空白数据库容器，打印迁移计划和部署检查。此步会占用资源，不应用迁移 |
| `python3 -I -B pilot.py status` | 只查看同版本试点项目状态，不需要服务凭据 |
| `python3 -I -B pilot.py init --members 1` | 审完部署检查后，仅对空库运行。显式迁移、收集静态文件、交互创建主账号和试用身份，检查初始状态。两名成员时在首次运行前将 1 改成 2，途中失败保留现场 |
| `python3 -I -B pilot.py start` | 复核隔离项目和迁移，启动受限 API 和内部静态服务。预期 `LOCAL OK`、健康 200、匿名 401/401。不会配置宿主机 Nginx，也没有公网访问地址 |
| `python3 -I -B pilot.py before`、`during`、`after` | 分别在首次授权前、已授权且已有发布资料、收回授权且已撤回资料时执行对应的一项。详见[试用检查](ERP_XIAOLING_PILOT_3E.md) |

`plan` 使用 `check --deploy --fail-level WARNING`。已知本机模拟的 HSTS 为 0 时 W004，300 时 W005、W021，命令非零退出。核对全部实际输出并由负责人评审，不能把非零退出写成上线通过。已有同名资源时不得重跑首次部署流程。执行 `init` 前核对主机、项目、数据库和版本归属。本轮没有新迁移，目标为 ERP 0024 和小灵 0009。

## 3 · 另行核验入口与真机

包内 `deploy/xiaoling-ecs.nginx.example` 是单独站点的待审样例。没有自动安装步骤。确认 80、443 的实际监听进程和现有 Nginx 布局，核查同名虚拟主机、证书、访问限制和继承的安全策略。样例默认拒绝所有人，仅向批准的来源开放，不能直接删除拒绝规则。需替换示例域名及证书路径。Nginx 终止 HTTPS，覆盖转发协议，统一设置本站 HSTS。审定 300 秒后与试点后端同步。仅在获准的变更窗口备份入口配置、运行 `nginx -t` 并安排平滑加载。先核验正式 ERP 健康，再验证试点。不得重置原站点或新增公网业务端口。

在网络获准的验收机上，用同版本解包目录和 Node 24 执行 `node scripts/check-xiaoling-site.mjs "https://$XL_PILOT_HOST" --pilot`。按[团队题单](ERP_XIAOLING_PILOT_3C.md)填写两台真实设备和 1–2 名成员的实际结果。默认仅指令模式。未实测前保留待验收状态。

## 4 · 停止及回退

若正式站变慢、资源紧张、权限异常或出现业务写入，立即暂停试用。若已接入测试站点，运维先限制其入口，按变更记录仅撤销新增虚拟主机，检查 Nginx 及原 ERP 健康。对已核实版本的试点项目执行 `python3 -I -B pilot.py stop`，保留容器与数据卷。用 `status` 复核。不得执行清卷或全局容器清理。恢复前确认独立试点备份和版本。需要恢复试点数据时先在独立空库核验，禁止指向生产数据库。

## 5 · 开发验证

在候选提交复跑 `python tests/xiaoling_ecs_bundle.py -v` 和 `python tests/xiaoling_pilot_bundle.py -v`。设置 `XL_COMPOSE` 和 `XL_CADDY` 到对应的已验证可执行文件。两组共 10 项通过，另有 47 项前端测试通过。Compose 5.3.1 解析无发布端口，Caddy 2.10.2 仅监听 Unix 套接字。临时本机套接字复测缺少协议及 HTTP 请求均返回 403，正确协议下首页、配置及脚本返回 200。宿主机检测使用模拟数据，未在真实 ECS 执行构建、Nginx 加载、资源压测和团队试用。

参考 [阿里云 Workbench 文件管理](https://help.aliyun.com/zh/ecs/user-guide/use-workbench-to-upload-a-file-to-a-linux-instance)、[Caddy Unix 监听](https://caddyserver.com/docs/caddyfile/directives/bind)、[Nginx 代理](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_pass)、[容器资源限制](https://docs.docker.com/engine/containers/resource_constraints/)。
