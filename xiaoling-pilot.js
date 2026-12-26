// Owner-only diagnostics. Keep selections and period filters within this session.
(function (root) {
  'use strict';

  root.createXiaolingPilot = function ({api, endpoint, skill, panel, e, badge, usd, productOptions, available, access, promptOnly}) {
    let period = '';
    const states = {ready: '检查通过', review: '需复核', blocked: '暂缓试点'};
    const fields = {title: '标题', tags: '标签', body: '正文', sku: '商品规格'};

    function selection(name, title, items) {
      return `<fieldset><legend>${title}</legend>
        ${items.length > 5 ? `<input type="search" aria-label="筛选${title}" placeholder="输入关键词筛选">` : ''}
        <div class="xl-options">${items.map(([id, label]) =>
          `<label class="xl-check"><input type="checkbox" name="${name}" value="${e(id)}">${e(label)}</label>`
        ).join('') || '<p>暂无可选项</p>'}</div></fieldset>`;
    }

    function readiness(members) {
      return `<details class="xl-preflight"><summary>试点范围与上线前检查 · ${e(skill().name)}</summary>
        <form id="xlReadiness"><p>请选 1–20 位成员和最多 20 个 SKU。不选 SKU 时只检查通用知识。检查不会授权、发起模型调用或扣费。</p>
          <div class="xl-grid">
            ${selection('members', '试点成员', members.map(m => [m.id, m.name + ' · ' + access[m.level]]))}
            ${selection('sku_ids', '试点 SKU', available().map(p => [p.skuId, p.name + ' · ' + p.sku]))}
          </div>
          <div class="xl-actions"><label>生成方式<select name="mode"><option value="prompt">指令模式</option>
            ${promptOnly?.() ? '' : '<option value="chat">模型回答</option>'}</select></label>
            <button type="submit" class="button primary">检查所选范围</button></div>
          <div id="xlReadinessResult" aria-live="polite"></div>
        </form></details>`;
    }

    function showChecks(data) {
      return `<section class="xl-diagnosis" data-state="${e(data.state)}">
        <div class="xl-between"><h3>${states[data.state]}</h3>
          ${badge(data.day + ' · 指令 v' + data.skill_version + ' · 知识库 v' + data.kb_revision)}</div>
        <ul>${data.checks.map(row => `<li data-state="${e(row.state)}"><strong>${e(row.label)} · ${states[row.state]}</strong>
          ${e(row.note)}</li>`).join('')}</ul>
        ${data.coverage.map(r => badge((r.sku ? r.sku + ' · 专属 ' + r.scoped + ' 条 · ' : '') + '通用 ' + r.general + ' 条')).join(' ')}
        <p>仅反映检查时的配置。请继续试查知识并人工核对结果。实际调用前还会按本次请求复核预算与额度。</p>
      </section>`;
    }

    function summary({window: w}) {
      return w ? `本期 ${e(w.start)} 至 ${e(w.end)} · 上期 ${e(w.previous_start)} 至 ${e(w.previous_end)}` :
        '当前显示全部评估。选择起止日期可与前一个等长时段比较。';
    }

    function comparison(previous, ratio) {
      if (!previous) return '';
      const {chat, prompt} = previous;
      if (!chat.reviewed && !prompt.reviewed) return '<p>上期暂无评估。</p>';
      return `<p class="xl-comparison">上期模型命中 ${ratio(chat.hits, chat.reviewed)} · 回答正确 ${ratio(chat.correct, chat.reviewed)}
        · 无依据陈述 ${chat.unsupported_claims} 处 · 已采用 ${chat.adopted} 次
        · 平均费用 ${chat.avg_cost_usd == null ? '暂无' : e(usd(chat.avg_cost_usd))}
        · 平均耗时 ${chat.avg_latency_ms == null ? '暂无' : chat.avg_latency_ms + ' ms'}<br>
        上期指令命中 ${ratio(prompt.hits, prompt.reviewed)} · 已采用 ${prompt.adopted} 次</p>`;
    }

    function pilotCards(report) {
      const metric = (title, value) => `<div><dt>${title}</dt><dd>${e(String(value))}</dd></div>`;
      const ratio = (n, d) => d ? Math.round(n * 100 / d) + '%（' + n + '/' + d + '）' : '暂无';
      return report.results.map(role => {
        const {prompt, chat} = role;
        return `<section class="xl-card"><h2>${e(role.name)}</h2>
          <h3>模型回答 · ${chat.reviewed} 次评估</h3>
          <dl class="xl-metrics">
            ${metric('检索到资料', chat.retrieved)}${metric('正确命中率', ratio(chat.hits, chat.reviewed))}
            ${metric('回答正确率', ratio(chat.correct, chat.reviewed))}${metric('无依据陈述', chat.unsupported_claims + ' 处')}
            ${metric('已采用', chat.adopted)}${metric('平均调用费用', chat.avg_cost_usd == null ? '暂无' : usd(chat.avg_cost_usd))}
            ${metric('平均调用耗时', chat.avg_latency_ms == null ? '暂无' : chat.avg_latency_ms + ' ms')}
          </dl>
          <h3>指令模式 · ${prompt.reviewed} 次评估</h3>
          <dl class="xl-metrics">${metric('检索到资料', prompt.retrieved)}${metric('正确命中率', ratio(prompt.hits, prompt.reviewed))}
            ${metric('已采用', prompt.adopted)}</dl>
          ${comparison(report.previous?.find(r => r.code === role.code), ratio)}</section>`;
      }).join('');
    }

    async function loadPage() {
      const [report, grants] = await Promise.all([
        api('pilot/' + period), skill()?.enabled ? api(endpoint('grants/')) : null,
      ]);
      return `<section class="xl-card xl-pilot">
        <h2>团队评估汇总</h2>
        <p>按马来西亚时间的首次评分日期统计团队自愿评分，每条记录计一次。删除记录会移除评分。费用和耗时仅计算已评分的模型回答。</p>
        <form id="xlPilotRange" class="xl-actions">
          <label>开始日期<input type="date" required name="start" max="${e(report.today)}" value="${e(report.window?.start || '')}"></label>
          <label>结束日期<input type="date" required name="end" max="${e(report.today)}" value="${e(report.window?.end || '')}"></label>
          <button type="submit" class="button secondary">按日期比较</button>
          <button type="submit" value="all" class="button secondary" formnovalidate>全部日期</button>
        </form>
        <p id="xlRangeSummary" aria-live="polite">${summary(report)}</p>
        <p id="xlProblem" role="alert" hidden></p>
        ${grants ? readiness(grants.members) + `<form id="xlProbe"><h3>试查知识 · ${e(skill()?.name || '')}</h3>
          <p>只查当前智能体的已发布知识，不调用模型，不写入个人历史。</p>
          <div class="xl-probe-fields"><label>适用范围<select name="scope">${productOptions('', '只查通用知识')}</select></label>
          <label>测试问题<input name="query" maxlength="2000" required placeholder="例如，帆布包的肩带怎么展示？"></label>
          <button type="submit" class="button primary">查看命中</button></div>
          <div id="xlProbeResult" aria-live="polite"></div>
        </form>` : '<p>请先启用当前智能体，再检查试点范围和试查知识。</p>'}</section>
        <div class="xl-grid xl-pilot-cards">${pilotCards(report)}</div>`;
    }

    function update(report) {
      const form = panel.querySelector('#xlPilotRange');
      if (!form) return;
      form.elements.start.max = form.elements.end.max = report.today;
      panel.querySelector('#xlRangeSummary').innerHTML = summary(report);
      panel.querySelector('.xl-pilot-cards').innerHTML = pilotCards(report);
    }

    async function refresh(valid) {
      const report = await api('pilot/' + period);
      if (valid()) update(report);
    }

    function changed(target) {
      if (target.form) panel.querySelector('#xlProblem').hidden = true;
      if (target.form?.id === 'xlProbe') panel.querySelector('#xlProbeResult').replaceChildren();
      if (target.form?.id !== 'xlReadiness') return;
      if (target.type === 'search') {
        const query = target.value.trim().toLowerCase();
        for (const label of target.closest('fieldset').querySelectorAll('label')) {
          label.hidden = !label.querySelector('input').checked && !label.textContent.toLowerCase().includes(query);
        }
      } else panel.querySelector('#xlReadinessResult').replaceChildren();
    }

    async function submit(form, submitter) {
      panel.querySelector('#xlProblem').hidden = true;
      const data = new FormData(form);
      if (form.id === 'xlPilotRange') {
        const next = submitter?.value === 'all' ? '' : '?' + new URLSearchParams(data);
        const report = await api('pilot/' + next);
        return () => {
          period = next;
          if (!period) form.elements.start.value = form.elements.end.value = '';
          update(report);
        };
      }
      if (form.id === 'xlReadiness') {
        const members = data.getAll('members'), sku_ids = data.getAll('sku_ids');
        const results = panel.querySelector('#xlReadinessResult');
        results.replaceChildren();
        if (!members.length || members.length > 20 || sku_ids.length > 20) {
          throw Object.assign(new Error('请选择 1–20 位成员和最多 20 个 SKU。'), {status: 400});
        }
        const report = await api(endpoint('pilot-check/'), 'POST', {members, sku_ids, mode: data.get('mode')});
        return () => { results.innerHTML = showChecks(report); };
      }
      if (form.id === 'xlProbe') {
        const chosen = available().find(p => p.skuId === data.get('scope'));
        if (data.get('scope') && !chosen) throw new Error('请重新选择有效商品');
        const results = panel.querySelector('#xlProbeResult');
        results.replaceChildren();
        const matches = await api(endpoint('search/'), 'POST', {
          input: data.get('query'), product_id: chosen?.apiProductId || null, sku_id: chosen?.skuId || null,
        });
        return () => {
          results.innerHTML = matches.results.map(hit =>
            `<article class="xl-entry"><h3>${e(hit.title)} · 修订 ${hit.version}</h3>
              ${hit.match ? badge((hit.match.scope === 'sku' ? '当前 SKU' : '通用') + ' · ' + fields[hit.match.field] + '命中') : ''}
              <p class="xl-body">${e(hit.body)}</p><p>${e(hit.source)}</p></article>`).join('') ||
            '<p>没有命中当前范围的已发布知识。请核对 SKU、关键词和有效期。</p>';
        };
      }
    }

    return {loadPage, refresh, changed, submit, clear: () => { period = ''; }};
  };
})(window);
