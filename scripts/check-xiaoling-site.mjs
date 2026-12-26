// Read-only release check for one approved ERP origin. No credentials or redirects.
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const local = file => readFile(new URL("../" + file, import.meta.url), "utf8");
const normalize = text => text.replace(/\r\n/g, "\n");

export async function checkSite(target, request = fetch, pilotRevision = null) {
  const site = URL.parse(target);
  if (!site || site.protocol !== "https:" || site.username || site.password ||
      site.pathname !== "/" || site.search || site.hash) {
    throw new Error("请只提供获准的 HTTPS 站点根地址，不含账号、路径或参数");
  }
  const pilot = pilotRevision !== null;
  if (pilot) {
    if (!/^[a-f0-9]{40}$/.test(pilotRevision) || site.port || process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") {
      throw new Error("试点检查需要完整发布版本、标准 HTTPS 端口和证书验证");
    }
    let redirect;
    try {
      redirect = await request("http://" + site.hostname + "/", {
        method: "GET", redirect: "manual", credentials: "omit", cache: "no-store",
        signal: AbortSignal.timeout(10000),
      });
    } catch {
      throw new Error("无法核对 HTTP 到 HTTPS 的跳转");
    }
    if (![301, 308].includes(redirect.status) || redirect.headers.get("location") !== site.origin + "/") {
      throw new Error("HTTP 首页没有永久跳转到同一站点的 HTTPS 首页");
    }
  }
  async function get(path, expected, type) {
    let res;
    try {
      res = await request(site.origin + path, {
        method: "GET", redirect: "error", credentials: "omit", cache: "no-store",
        signal: AbortSignal.timeout(10000),
      });
    } catch {
      throw new Error(path + " 连接失败，请核对证书、站点地址、网络和重定向");
    }
    if (res.status !== expected) throw new Error(`${path} HTTP ${res.status}，预期 ${expected}`);
    const header = key => res.headers.get(key) || "";
    const hsts = header("strict-transport-security");
    if (!/^max-age=[1-9]\d*(?:\s*;\s*(?:includeSubDomains|preload))*$/i.test(hsts)) {
      throw new Error(path + " 缺少有效的 HSTS 响应头，或存在重复设置");
    }
    if (pilot && hsts !== "max-age=300") throw new Error(path + " 与试点 HSTS 策略不一致，预期仅本站 300 秒");
    if (pilot && !/^deny$/i.test(header("x-frame-options"))) throw new Error(path + " 未禁止嵌入框架");
    if (pilot && path.startsWith("/api/") && !["no-store", "private"].every(
      directive => header("cache-control").toLowerCase().split(",").map(v => v.trim()).includes(directive)
    )) throw new Error(path + " 没有同时声明 private 和 no-store");
    if (header("x-content-type-options").toLowerCase() !== "nosniff" ||
        !type.test(header("content-type").split(";")[0].trim())) {
      throw new Error(path + " 内容类型或 nosniff 响应头不符合预期");
    }
    return res;
  }
  const home = await get("/", 200, /^text\/html$/i);
  if (!/^deny$/i.test(home.headers.get("x-frame-options"))) throw new Error("首页未禁止嵌入框架");
  const html = await home.text();
  if (!html.includes('id="xlNav" hidden') || !html.includes('src="runtime-config.js"')) {
    throw new Error("未找到受权限控制的工作台或团队运行配置");
  }
  const runtime = await get("/runtime-config.js", 200, /^(?:application|text)\/javascript$/i);
  const config = await runtime.text();
  if (!/\bno-store\b/i.test(runtime.headers.get("cache-control")) ||
      !/["']?mode["']?\s*:\s*["']team["']/.test(config) ||
      !/["']?apiBase["']?\s*:\s*["']\/api["']/.test(config) ||
      !/["']?allowLocalFallback["']?\s*:\s*false\b/.test(config)) {
    throw new Error("请核对团队模式、同源 API、本地回退和运行配置的缓存设置");
  }
  const index = await local("index.html");
  if (pilot) {
    if (normalize(html) !== normalize(index)) throw new Error("首页与试点包不一致");
    const expectedConfig = (await local("deploy/Caddyfile")).match(/respond \x60(window\.DONGBO_CONFIG = .+?)\x60 200/);
    if (!expectedConfig || config.trim() !== expectedConfig[1]) throw new Error("运行配置与试点包不一致");
    const css = index.match(/href="(styles\.css\?v=[\w.-]+)"/);
    if (!css) throw new Error("缺少 ERP 样式版本");
    const styles = await get("/" + css[1], 200, /^text\/css$/i);
    if (normalize(await styles.text()) !== normalize(await local("styles.css"))) throw new Error("ERP 样式与试点包不一致");
  }
  const assets = [...index.matchAll(/(?:src|href)="((?:team|app|xiaoling(?:-imports|-pilot)?)\.(?:css|js))(\?v=[\w.-]+)"/g)];
  if (assets.length !== 6) throw new Error("请核对本地工作台资源清单");
  let previous = -1;
  for (const [tag, file, version] of assets) {
    const pos = html.indexOf(tag);
    if (pos <= previous) throw new Error(file + " 未按当前版本和顺序加载");
    previous = pos;
    const type = file.endsWith(".js") ? /^(?:application|text)\/javascript$/i : /^text\/css$/i;
    const remote = await get("/" + file + version, 200, type);
    if (normalize(await remote.text()) !== normalize(await local(file))) throw new Error(file + " 与当前检出版本不一致");
  }
  const health = await get("/api/health/", 200, /^application\/json$/i);
  const state = await health.json().catch(() => ({}));
  if (state?.status !== "ok" || state?.database !== "ok") throw new Error("ERP 或数据库健康检查异常");
  if (pilot) {
    if (health.headers.get("x-xiaoling-pilot") !== pilotRevision ||
        health.headers.get("x-xiaoling-mode") !== "prompt-only") {
      throw new Error("试点后端版本或指令模式与发布包不一致");
    }
    await get("/api/auth/me/", 401, /^application\/json$/i);
  }
  const denied = await get("/api/xiaoling/skills/", 401, /^application\/json$/i);
  if (!/\bno-store\b/i.test(denied.headers.get("cache-control"))) throw new Error("工作台响应未禁止缓存");
  const summary = "已验证团队模式、HTTPS 响应头、6 项静态资源、服务与数据库健康状态及匿名访问限制";
  return pilot ? summary + "。已核对同站跳转、首页、ERP 样式和仅指令试点版本 " + pilotRevision : summary;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length > 4 || (process.argv[3] && process.argv[3] !== "--pilot")) {
      throw new Error("用法 node scripts/check-xiaoling-site.mjs https://pilot.invalid [--pilot]");
    }
    const revision = process.argv[3] === "--pilot" ? (await local("backend/xiaoling-pilot.rev").catch(() => {
      throw new Error("缺少试点版本标识，请在解包后的目录执行");
    })).trim() : null;
    console.log(await checkSite(process.argv[2], fetch, revision));
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}
