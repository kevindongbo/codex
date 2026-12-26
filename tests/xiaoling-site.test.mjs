import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { checkSite } from "../scripts/check-xiaoling-site.mjs";

const origin = "https://pilot.invalid";
const local = file => readFile(new URL("../" + file, import.meta.url), "utf8");

function fixture(change = () => {}) {
  return async (url, init) => {
    assert.equal(new URL(url).origin, origin);
    assert.equal(init.redirect, "error");
    assert.equal(init.credentials, "omit");
    assert.equal(init.method, "GET");
    const path = new URL(url).pathname;
    const headers = {
      "Content-Type": "application/json", "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY", "Strict-Transport-Security": "max-age=300",
      "Cache-Control": "no-store",
    };
    const result = {headers, status: 200};
    if (path === "/") {
      headers["Content-Type"] = "text/html";
      result.body = await local("index.html");
    } else if (path === "/api/health/") {
      result.body = '{"status":"ok","database":"ok"}';
    } else if (path === "/api/xiaoling/skills/") {
      result.status = 401;
    } else {
      headers["Content-Type"] = path.endsWith(".js") ? "text/javascript" : "text/css";
      result.body = path === "/runtime-config.js"
        ? 'window.DONGBO_CONFIG = { mode: "team", apiBase: "/api", allowLocalFallback: false };'
        : await local(path.slice(1));
    }
    change(path, result);
    return new Response(result.body, result);
  };
}

test("read-only team site check verifies deployed assets, headers and anonymous isolation", async () => {
  assert.match(await checkSite(origin, fixture()), /6 项静态资源/);
  for (const bad of ["http://pilot.invalid", origin + "/elsewhere", origin + "?query=x", ""]) {
    await assert.rejects(checkSite(bad, fixture()), /HTTPS/);
  }
});

test("readiness rejects missing headers, stale assets, fallback, unhealthy DB and an exposed workspace", async () => {
  for (const [path, change, pattern] of [
    ["/", r => { delete r.headers["Strict-Transport-Security"]; }, /HSTS/],
    ["/runtime-config.js", r => { r.body = r.body.replace("false", "true"); }, /团队模式/],
    ["/xiaoling-pilot.js", r => { r.body = "old version"; }, /不一致/],
    ["/api/health/", r => { r.body = '{"status":"ok","database":"offline"}'; }, /数据库/],
    ["/api/xiaoling/skills/", r => { r.status = 200; }, /401/],
  ]) {
    await assert.rejects(checkSite(origin, fixture((p, r) => { if (p === path) change(r); })), pattern);
  }
});

test("Compose exposes the same explicitly enabled HSTS policy on web and API", async () => {
  const compose = await local("docker-compose.yml");
  for (const setting of ["SECONDS", "SCOPE"]) {
    const field = "DJANGO_SECURE_HSTS_" + setting;
    const fallback = setting === "SECONDS" ? "0" : "host";
    assert.equal(compose.split(field + ": ${" + field + ":-" + fallback + "}").length - 1, 2);
  }
  const proxy = await local("deploy/Caddyfile");
  assert.match(proxy, /@hsts \{\s*protocol https/);
  assert.match(proxy, /header @hsts >Strict-Transport-Security/);
});
