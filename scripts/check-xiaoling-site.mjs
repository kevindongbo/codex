// Read-only release check for one approved ERP origin. No credentials or redirects.
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const local = file => readFile(new URL("../" + file, import.meta.url), "utf8");
const normalize = text => text.replace(/\r\n/g, "\n");

export async function checkSite(target, request = fetch) {
  const site = URL.parse(target);
  if (!site || site.protocol !== "https:" || site.username || site.password ||
      site.pathname !== "/" || site.search || site.hash) {
    throw new Error("请只提供获准的 HTTPS 站点根地址，不含账号、路径或参数");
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
  const denied = await get("/api/xiaoling/skills/", 401, /^application\/json$/i);
  if (!/\bno-store\b/i.test(denied.headers.get("cache-control"))) throw new Error("工作台响应未禁止缓存");
  return "已验证团队模式、HTTPS 响应头、6 项静态资源、服务与数据库健康状态及匿名访问限制";
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    console.log(await checkSite(process.argv[2]));
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}
