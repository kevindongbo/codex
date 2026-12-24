// Session-scoped workbench. No prompts, member lists or knowledge in browser storage.
(function (root) {
  'use strict';

  function eligible(product) {
    return Boolean(product && product.kind === 'own' && product.status === 'active' &&
      product.skuActive !== false && product.apiProductId && product.skuId);
  }

  function createXiaolingDesk({gateway, products, navigate, refreshRows, escape: e, toast, onSessionError}) {
    const nav = document.getElementById('xlNav');
    const side = document.getElementById('xlSide');
    const panel = document.getElementById('xlDesk');
    const tabs = {chat: '内容生成', knowledge: '知识库', history: '个人历史', skills: '智能体管理', model: '模型与费用'};
    const managing = () => tab === 'skills' || tab === 'model';
    let proposal = null;
    const access = {none: '未授权', use: '使用', edit: '维护草稿', publish: '发布与撤回', owner: '主账号'};
    let account = '', active = false, tab = '', epoch = 0, busy = false;
    let skills = [], catalog = [], options = {}, owner = false, code = '', sku = '', input = '', result = null;
    let rows = [], page = 1, trash = false, query = '', edit = null, requestId = null;
    const skill = () => skills.find(s => s.code === code);
    const editable = () => ['owner', 'publish', 'edit'].includes(skill()?.level);
    const publisher = () => ['owner', 'publish'].includes(skill()?.level);
    const current = () => gateway.user && gateway.organizationId ? gateway.organizationId + '/' + gateway.user.id : '';
    const available = () => products().filter(eligible);
    const date = value => new Date(value).toLocaleString('zh-CN', {hour12: false});
    const badge = text => `<span class="xl-badge">${e(text)}</span>`;
    const button = (action, label, id = '', style = 'secondary') =>
      `<button type="button" class="button ${style}" data-xl="${action}" data-value="${e(id)}">${e(label)}</button>`;
    const empty = (title, detail, actions = '') =>
      `<div class="xl-empty"><strong>${e(title)}</strong><p>${e(detail)}</p>${actions}</div>`;
    const api = (path, method = 'GET', body) => gateway.request('/xiaoling/' + path, {method, body});
    const endpoint = suffix => 'skills/' + encodeURIComponent(code) + '/' + suffix;
    const option = (id, label, value) =>
      `<option value="${e(id)}" ${id === value ? 'selected' : ''}>${e(label)}</option>`;

    function productOptions(value, placeholder) {
      const choices = available();
      const missing = value && !choices.some(p => p.skuId === value);
      return option('', placeholder, value) + (missing ? option(value, '原 SKU 已不可用，请重新选择', value) : '') +
        choices.map(p => option(p.skuId, p.name + ' · ' + p.sku, value)).join('');
    }

    function resetTask() {
      sku = input = '';
      options = {};
      proposal = result = edit = requestId = null;
      resetList();
    }

    function resetList() {
      page = 1;
      query = '';
      trash = false;
      rows = [];
      edit = null;
    }

    function sync(authenticated, visible) {
      const next = authenticated ? current() : '';
      const changed = account !== next;
      if (changed) {
        ++epoch;
        account = next;
        active = false;
        owner = busy = false;
        code = tab = '';
        skills = [];
        catalog = [];
        resetTask();
        side.replaceChildren();
        panel.replaceChildren();
        nav.hidden = true;
        refreshRows();
      }
      if (!account) return;
      const name = location.hash.split('/')[1];
      const nextTab = Object.hasOwn(tabs, name) ? name : 'chat';
      const entering = visible && (!active || nextTab !== tab);
      if (!visible && active) {
        ++epoch;
        busy = false;
        panel.replaceChildren();
        proposal = edit = result = null;
      }
      active = visible;
      if (entering) {
        proposal = null;
        resetList();
        tab = nextTab;
      }
      if (changed || entering) load();
    }

    function updateProfile(profile) {
      const old = skill();
      skills = profile.skills;
      owner = profile.can_manage;
      catalog = owner ? (profile.available || []) : [];
      nav.hidden = !owner && !skills.length;
      if (!skill() || (!skill().enabled && !managing())) {
        const next = skills.find(s => s.enabled) || skills[0];
        if (code !== next?.code) resetTask();
        code = next?.code || '';
      }
      if (old && (old.kb_revision !== skill()?.kb_revision || old.level !== skill()?.level || old.can_chat !== skill()?.can_chat)) {
        proposal = result = null;
        edit = null;
        requestId = null;
      }
      refreshRows();
    }

    function sidebar() {
      const icons = {chat: '✎', knowledge: '▤', history: '◷', skills: '⚙', model: '◫'};
      const links = Object.entries(tabs).filter(([key]) =>
        key === 'model' ? owner && skills.length : key === 'skills' ? owner : skill()?.enabled && (key !== 'knowledge' || editable()));
      side.innerHTML = `<div class="sidebar-heading"><span>小灵工作台</span><small>TikTok · 马来西亚</small></div>
        <nav class="sidebar-nav" aria-label="小灵功能"><div class="sidebar-group"><p>工作区</p>
        ${links.map(([key, label]) => `<button type="button" data-xl="go" data-value="${key}"
          class="side-link ${tab === key ? 'active' : ''}"><span class="side-icon" aria-hidden="true">${icons[key]}</span><span>${label}</span></button>`).join('')}
        </div></nav>`;
    }

    function heading() {
      const choices = skills.filter(s => s.enabled || managing());
      const select = choices.map(s => option(s.code, s.name + (s.enabled ? '' : ' · 已停用'), code)).join('');
      return `<div class="xl-heading"><div><p class="eyebrow">小灵 AI 工作台 / TikTok MY</p>
        <h1>${skills.length ? tabs[tab] : '选择智能体'}</h1></div><div class="xl-actions">
        ${select ? `<select id="xlSkill" aria-label="切换智能体">${select}</select>` : ''}
        ${tab === 'chat' && owner && select && catalog.length ? button('go', '启用更多智能体', 'skills') : ''}
        ${button('refresh', '刷新')}</div></div>`;
    }

    function failure(err) {
      if (err.status === 401) return onSessionError(err);
      if (err.status === 403 || err.status === 404) {
        resetTask();
        if (active) panel.innerHTML = empty('当前内容不可用', '请重新检查账号权限和资料状态。', button('refresh', '重新加载'));
      }
      const problem = panel.querySelector('#xlProblem');
      if (problem && [400, 409, 429].includes(err.status)) {
        problem.textContent = err.message || '请检查任务材料与选项';
        problem.hidden = false;
        problem.scrollIntoView({block: 'nearest'});
        return;
      }
      toast(err.message || '操作失败，请重试');
    }

    async function load() {
      const version = ++epoch;
      const valid = () => version === epoch && account && current() === account;
      busy = false;
      panel.removeAttribute('inert');
      if (active) panel.innerHTML = empty('加载中', '正在核对智能体权限与资料版本…');
      try {
        const profile = await api('skills/');
        if (!valid()) return;
        updateProfile(profile);
        if (!active) return;
        if (nav.hidden) {
          toast('当前账号尚未获授权');
          return navigate('products');
        }
        if ((tab === 'knowledge' && !editable()) || (managing() && !owner)) return navigate('xiaoling', 'chat');
        sidebar();
        if (!skills.length || (!skill()?.enabled && !managing())) {
          panel.innerHTML = heading() + catalogCards() + (skills.length ?
            empty('当前没有已启用的智能体', '进入管理中心重新启用已有智能体。', button('go', '智能体管理', 'skills')) : '');
          return;
        }
        let body;
        if (tab === 'knowledge') {
          const list = await api(endpoint('items/') + '?page=' + page + '&deleted=' + Number(trash) + '&q=' + encodeURIComponent(query));
          if (!valid()) return;
          rows = list.results;
          body = library(list);
        } else if (tab === 'history') {
          const list = await api('runs/?skill=' + encodeURIComponent(code) + '&page=' + page);
          if (!valid()) return;
          body = historyList(list);
        } else if (tab === 'model') {
          const report = await api(endpoint('model/'));
          if (!valid()) return;
          body = modelSettings(report);
        } else if (tab === 'skills') {
          const grants = await api(endpoint('grants/'));
          if (!valid()) return;
          body = catalogCards() + management(grants);
        } else {
          body = composer();
        }
        panel.innerHTML = heading() + body;
      } catch (err) {
        if (!valid()) return;
        if (active) panel.innerHTML = empty('暂时无法加载小灵', '请检查团队连接后重试。', button('refresh', '重试'));
        if (active || err.status === 401) failure(err);
      }
    }

    const usd = amount => 'US$' + String(amount ?? '0').replace(/(\.\d{2,}?)0+$/, '$1');
    const states = {pending: '调用中', uncertain: '待核对', failed: '未生成', success: '已完成',
      completed: '已完成', outdated: '已失效'};
    function costNote(u) {
      const cost = u.cost_usd == null ? '预留 ' + usd(u.held_usd) : '估算 ' + usd(u.cost_usd);
      const counts = u.input_tokens == null ? '用量待核对' :
        `输入 ${u.input_tokens}（含缓存 ${u.cached_tokens}） · 输出 ${u.output_tokens}`;
      const elapsed = u.latency_ms ? ' · ' + u.latency_ms + ' 毫秒' : '';
      return e(`${u.model} · ${counts} · ${cost}${elapsed}${u.reconciled ? ' · 已核对' : ''}`);
    }

    function modelSettings(report) {
      const config = report.binding || {};
      const usage = report.usage;
      const stats = [
        ['剩余预算', usd(usage.remaining_usd)], ['已用估算', usd(usage.cost_usd)],
        ['已预留', usd(usage.held_usd)], ['成功 / 总请求', usage.successes + ' / ' + usage.requests],
        ['输入 Token', usage.input_tokens], ['其中已缓存', usage.cached_tokens], ['输出 Token', usage.output_tokens],
        ['待核对 / 调用中', usage.pending],
        ['平均耗时', usage.average_latency_ms == null ? '—' : usage.average_latency_ms + ' 毫秒'],
        ['失败率', usage.failure_percent == null ? '—' : usage.failure_percent + '%']
      ];
      const providers = option('', '选择 ERP 已配置的 OpenAI 服务', config.provider_id) +
        report.providers.map(p => option(p.id, p.name + ' · ' + p.model, config.provider_id)).join('');
      const amount = (name, title, step, min, max, value = '') =>
        `<label>${title}<input name="${name}" type="number" min="${min}" max="${max}" step="${step}"
          required value="${e(config[name] ?? value)}"></label>`;
      const items = report.unresolved.map(c => `<div class="xl-entry">
        <strong>${e(c.model)} · ${e(usd(c.held_usd))}</strong><p>${e(date(c.at))} · ${e(c.reason || (c.can_reconcile ? '等待核对' : '调用中'))}</p>
        ${c.can_reconcile ? `<details><summary>核对本次用量</summary>
          <form data-reconcile="${e(c.id)}"><p>请按服务商的实际记录填写。确认未计费时三项填 0。结算后不可重复提交。</p>
          <div class="xl-fields">${['input_tokens', 'cached_tokens', 'output_tokens'].map((key, i) =>
            amount(key, ['输入总量', '其中缓存', '输出总量'][i], 1, 0, 100000000)).join('')}</div>
          <button type="submit" class="button secondary">确认核对用量</button></form></details>` : ''}</div>`).join('');
      return `<div class="xl-grid xl-settings"><form id="xlPricing" class="xl-card" data-version="${config.version || 0}">
        <div class="xl-between"><h2>${e(skill().name)} · 模型设置</h2>${badge(report.available ? '已绑定' : '未启用')}</div>
        <label>模型服务<select required name="provider_id">${providers}</select></label>
        ${!report.providers.length ? '<p class="xl-warning">暂无符合条件的服务。请先在 ERP 模型配置中启用 OpenAI 官方服务。</p>' : ''}
        ${config.enabled && !report.available ? '<p class="xl-warning">原服务已变更或不可用。请核对模型与单价，重新保存后才能使用。</p>' : ''}
        <h3>单价与限额</h3><p>按每百万 Token 的美元单价填写。缓存无折扣时，填入与输入相同的单价。</p>
        <div class="xl-fields">
        ${amount('input_price', '输入单价', '0.000001', '0.000001', '9999.999999')}
        ${amount('cached_price', '缓存输入单价', '0.000001', '0', '9999.999999')}
        ${amount('output_price', '输出单价', '0.000001', '0.000001', '9999.999999')}
        ${amount('monthly_budget', '月预算（美元）', '0.01', '0', '99999999.99', 0)}
        ${amount('max_output_tokens', '单次输出上限', '1', '16', '16384', 2048)}
        ${amount('timeout_seconds', '超时（秒）', '1', '1', '120', 25)}</div>
        <label>每人每日请求上限（次）<input name="daily_limit" type="number" min="0" max="100000" step="1"
          placeholder="留空只限制月预算" value="${e(config.daily_limit ?? '')}"></label>
        <p>月预算由本智能体所有成员共用。每人次数在马来西亚时间零点重置，失败也计次。任一限额填 0 将拦截模型请求，仍可生成指令。</p>
        <p id="xlProblem" role="alert" hidden></p>
        <div class="xl-actions"><button class="button primary" type="submit" ${report.providers.length ? '' : 'disabled'}>保存并启用</button>
          ${config.enabled ? button('pause-model', '停用模型', config.version) : ''}</div>
        </form><section class="xl-card">
        <div class="xl-between"><h2>团队用量</h2>${badge(usage.month + ' · 马来西亚')}</div>
        <p>月预算 ${e(usd(config.monthly_budget))} · 仅统计本智能体</p>
        <dl class="xl-stats">${stats.map(([name, value]) => `<div><dt>${name}</dt><dd>${e(value)}</dd></div>`).join('')}</dl>
        ${Number(usage.over_usd) > 0 ? `<p class="xl-warning">当前超出预算 ${e(usd(usage.over_usd))}，已暂停新请求。</p>` : ''}
        <p>按调用时填写的价格估算，实际扣款以服务商账单为准。调用前按输入规模与输出上限预留，返回用量后结算。平均耗时和失败率只统计已结算的请求。</p>
        ${items ? `<h3>尚未结算的请求（含往月）</h3>${items}` : ''}
        </section></div>`;
    }

    function answerText(answer) {
      if (!answer) return '';
      const titles = {drafts: '标题', tags: '标签', shots: '分镜', duration_seconds: '总时长（秒）',
        continuity_notes: '连续性检查', intent: '意图', reply_ms: '马来语私信草稿', summary_zh: '中文说明',
        next_steps: '跟进建议', global_prompt: '全局设定', shot_prompts: '逐镜提示词',
        negative_prompt: '负面提示词', reference_checklist: '参考素材', answer: '回答'};
      return Object.entries(titles).flatMap(([key, title]) => {
        const value = answer[key];
        if (!value || !value.length && Array.isArray(value)) return [];
        const lines = Array.isArray(value) ? value.map(x => typeof x === 'string' ? x :
          `第 ${x.number} 镜 · ${x.start}–${x.end} 秒\n${x.text}`) : [value];
        return [title + '\n' + lines.join(key === 'tags' ? ' ' : '\n')];
      }).join('\n\n');
    }

    function output() {
      if (proposal) {
        const {info} = proposal;
        return `<section class="xl-card xl-preview"><div class="xl-between"><h2>确认发送范围</h2>${badge(info.model)}</div>
          <p>将向 OpenAI 发送下方工作指令与材料。包含本次任务、选中商品的允许字段和本库命中内容，不携带历史对话。</p>
          <pre tabindex="0">${e(info.instructions + '\n\n' + info.input)}</pre>
          ${info.daily_limit == null ? '' : `<p>今日剩余 ${e(info.daily_remaining)} / ${e(info.daily_limit)} 次，确认发送将使用 1 次。</p>`}
          <p class="xl-warning">预计预留 ${e(usd(info.reserve_usd))} · 输出上限 ${info.max_output_tokens} Token。确认发送后可能产生费用。</p>
          <div class="xl-actions">${button('send-chat', '确认发送并生成', '', 'primary')}${button('cancel-chat', '取消')}</div></section>`;
      }
      if (!result) return `<section class="xl-card xl-preview"><h2>结果预览</h2>
        ${empty('等待生成', '系统将从当前智能体的已发布知识中查找依据。')}</section>`;
      const chat = result.mode === 'chat';
      const text = chat ? answerText(result.answer) : result.prompt;
      const sources = result.citations.map((c, i) => {
        if (chat && !result.answer?.sources.includes(i + 1)) return '';
        return `<li>${i + 1}. ${e(c.title)} · 修订 ${c.version}${c.source ? ' / ' + e(c.source) : ''}</li>`;
      }).join('');
      return `<section class="xl-card xl-preview"><div class="xl-between"><h2>${chat ?
        '模型结果 · ' + states[result.status] : '指令预览'}</h2>${badge('知识库 v' + result.kb_revision)}</div>
        ${result.usage ? `<p>${costNote(result.usage)}</p>` : ''}
        ${result.missing_fields?.length ? `<p class="xl-warning">待补充 · ${e(result.missing_fields.join('、'))}</p>` : ''}
        ${result.warnings.map(w => `<p class="xl-warning">${e(w)}</p>`).join('')}
        ${text ? `<pre tabindex="0">${e(text)}</pre><div class="xl-actions">
          ${button('copy', chat ? '复制结果' : '复制指令', '', 'primary')}
          ${result.answer?.reply_ms ? button('copy-reply', '只复制私信') : ''}
          ${result.adopted ? badge('已采用') : button('adopt', '标记采用')}</div>` : ''}
        ${sources ? `<h3>本次引用</h3><ul>${sources}</ul>` : ''}</section>`;
    }

    function catalogCards() {
      if (!owner || !catalog.length) return '';
      return `<section class="xl-card xl-catalog"><h2>可启用的专业智能体</h2>
        <p>每个智能体都有独立的知识库和成员权限。启用后仅主账号可用。</p>
        <div class="xl-roles">${catalog.map(role =>
          `<article><h3>${e(role.name)}</h3><p>${e(role.summary)}</p>
            ${button('start', '启用' + role.name, role.code, 'primary')}</article>`
        ).join('')}</div></section>`;
    }

    function taskFields() {
      const fields = skill().option_fields || [];
      if (!fields.length) return '';
      const controls = fields.map(field => {
        const value = String(options[field.name] ?? field.initial ?? '');
        const attrs = `name="${e(field.name)}" data-xl-option ${field.required ? 'required' : ''}`;
        let control;
        if (field.type === 'select') {
          control = `<select ${attrs}>${field.choices.map(([key, title]) => option(key, title, value)).join('')}</select>`;
        } else {
          const limits = field.type === 'number' ?
            `min="${e(field.min)}" max="${e(field.max)}" step="${e(field.step)}"` :
            field.maxlength ? `maxlength="${e(field.maxlength)}"` : '';
          control = `<input type="${e(field.type)}" ${attrs} ${limits} value="${e(value)}" placeholder="${e(field.placeholder)}">`;
        }
        const wide = ['constraints', 'references', 'scene', 'audience', 'goal'].includes(field.name);
        return `<label class="${wide ? 'xl-wide' : ''}">${e(field.label)}${field.required ? ' *' : ''}${control}</label>`;
      });
      return `<div class="xl-fields">${controls.join('')}</div>`;
    }

    function composer() {
      const {name, task} = skill();
      const config = {
        product_title: ['商品卖点或原稿', '例如，帆布托特包有两个外袋，通勤时拿钥匙方便。'],
        script: ['商品卖点或主题', '例如，用通勤路上找钥匙的场景展示帆布包外袋。'],
        creator_reply: ['合作问题或脱敏来信 *', '例如，Nak'],
        shot_prompts: ['带时间的分镜 *', '01 | 0-3 | 女主在玄关拿起帆布包\n02 | 3-15 | 镜头跟随她转身出门']
      };
      const [label, placeholder] = config[task] || ['任务材料', '填写本次任务需要的事实和限制。'];
      const shots = task === 'shot_prompts';
      const creator = task === 'creator_reply';
      const note = shots ? '每行一镜，按「镜号 | 起止秒数 | 画面动作」填写，从 0 秒连续到总时长。留空重做镜号即处理全部镜头。' :
        creator ? '请先移除姓名、地址和联系方式。只填本次已核实的合作条件，未知项留空。有效期按马来西亚日期判断。' : '';
      return `<div class="xl-grid"><form class="xl-card" id="xlCompose">
        <div class="xl-between"><h2>${e(name)}</h2>${badge(skill().can_chat ? '可使用 ChatGPT' : '指令模式')}</div>
        <label>商品与规格<select id="xlSku" name="sku">${productOptions(sku, '不关联商品，直接填写材料')}</select></label>
        <label>${label}<textarea name="input" rows="${shots ? 5 : 4}" maxlength="${shots ? 12000 : 2000}"
          ${shots || creator ? 'required' : ''} placeholder="${e(placeholder)}">${e(input)}</textarea></label>
        ${note ? `<p class="xl-note">${note}</p>` : ''}
        ${taskFields()}
        <p>${skill().can_chat ? '生成指令不调用模型。使用 ChatGPT 前需先预览，确认后才发送。' :
          '仅组装可复制的提问，不调用模型。复制前请核对内容。'}</p>
        <p id="xlProblem" role="alert" hidden></p>
        <div class="xl-actions"><button class="button ${skill().can_chat ? 'secondary' : 'primary'}" type="submit">生成指令</button>
        ${skill().can_chat ? '<button class="button primary" type="submit" value="chat">预览模型请求</button>' : ''}
        ${button('reset', '清空')}${editable() ? button('go', '管理知识', 'knowledge') : ''}</div>
      </form>${output()}</div>`;
    }

    function pager(list) {
      return `<div class="xl-actions xl-pagination">${list.previous ? button('prev', '上一页') : ''}
        <span>第 ${page} 页 · 共 ${list.count} 条</span>${list.next ? button('next', '下一页') : ''}</div>`;
    }

    function library(list) {
      const stockCodes = new Map(available().map(p => [p.skuId, p.sku]));
      const cards = rows.map(r => {
        const scope = r.sku_id ? 'SKU · ' + (stockCodes.get(r.sku_id) || '已不可用') : '通用';
        const state = trash ? '回收站' : r.published ? (r.expired ? '已过期' : '已发布') :
          r.live_version ? '新草稿 · 已有发布版' : '草稿';
        const validity = r.valid_until ? (r.expired ? '已过期 · ' : '有效至 ') + r.valid_until : '';
        const actions = trash ? (publisher() ? button('restore', '恢复为草稿', r.id) : '') :
          button('edit', '编辑', r.id) + (publisher() ? (
            (!r.published ? button('publish', '发布', r.id) : '') +
            (r.live_version ? button('disable', '撤回', r.id) : '') + button('delete', '删除', r.id, 'danger')) : '');
        return `<article class="xl-entry"><div class="xl-between"><h3>${e(r.title)}</h3>${badge(state)}</div>
          <p class="xl-body">${e(r.body)}</p><p>${e([r.tags, r.source, scope, validity].filter(Boolean).join(' · '))}</p>
          <div class="xl-actions">${actions}</div></article>`;
      }).join('');
      const item = edit || {};
      return `<div class="xl-grid xl-library"><section class="xl-card">
        <div class="xl-between"><h2>${e(skill().name)} · ${trash ? '回收站' : '知识库'}</h2>
        ${button('trash', trash ? '返回知识库' : '回收站')}</div>
        <form class="xl-actions xl-search" id="xlSearch"><input type="search" name="query" value="${e(query)}" aria-label="搜索知识" placeholder="标题、标签或正文" maxlength="120">
        <button class="button secondary" type="submit">搜索</button></form>
        ${cards || empty(trash ? '回收站为空' : '暂无匹配知识', query ? '请调整搜索词。' : '仅已发布的条目会进入指令。')}
        ${pager(list)}</section>
        ${trash ? `<section class="xl-card"><h2>如何恢复</h2><p>恢复后条目先进入草稿，重新发布才会被引用。</p></section>` :
        `<form class="xl-card" id="xlEditor"><div class="xl-between"><h2>${edit ? '编辑知识' : '新增知识点'}</h2>
          ${badge(access[skill().level])}</div>
          <label>标题<input required name="title" maxlength="120" value="${e(item.title)}" placeholder="例如，帆布包的开口设计"></label>
          <label>正文<textarea required name="body" rows="5" maxlength="3000">${e(item.body)}</textarea></label>
          <label>标签<input name="tags" maxlength="240" value="${e(item.tags)}" placeholder="例如，帆布包、通勤"></label>
          <label>来源<input name="source" maxlength="240" value="${e(item.source)}" placeholder="例如，商品规格表"></label>
          <label>适用范围<select name="scope">${productOptions(item.sku_id || '', '本智能体通用')}</select></label>
          <label>有效至（可选，马来西亚日期）<input type="date" name="valid_until" value="${e(item.valid_until)}"></label>
          ${skill().task === 'creator_reply' ? '<p class="xl-note">请先移除联系方式。限时条件应填写截止日，过期后不会再被引用。</p>' : ''}
          <div class="xl-actions"><button class="button secondary" type="submit">保存草稿</button>
          ${publisher() ? '<button class="button primary" type="submit" value="publish">保存并发布</button>' : ''}
          ${edit ? button('cancel', '取消') : ''}</div></form>`}</div>`;
    }

    function management(grants) {
      const members = grants.members.map(m => `<form data-member="${e(m.id)}" data-version="${grants.version}" class="xl-member">
        <strong>${e(m.name)}</strong><select name="level" aria-label="${e(m.name)} 的权限">
        ${['none', 'use', 'edit', 'publish'].map(key => option(key, access[key], m.level)).join('')}</select>
        <button class="button secondary" type="submit">保存</button></form>`).join('');
      return `<div class="xl-grid"><section class="xl-card">
        <div class="xl-between"><h2>${e(skill().name)}</h2>${badge(skill().enabled ? '已启用' : '已停用')}</div>
        <p>${e(code)} · Skill v${skill().skill_version} · 知识库 v${skill().kb_revision}</p>
        ${button('toggle', skill().enabled ? '停用智能体' : '重新启用')}
        <h3>成员权限</h3><p>使用者可生成指令。维护员可编辑草稿。发布者还可发布、删除和恢复条目。</p>
        ${members || empty('暂无其他成员', '请先在账号与权限中添加成员。')}</section>
        <form class="xl-card" id="xlCreate"><h2>新建独立智能体</h2><p>从空知识库开始，默认仅主账号可用。</p>
        <label>名称<input name="name" maxlength="60" required></label>
        <label>唯一标识<input name="code" maxlength="60" minlength="2" pattern="[a-z][a-z0-9\\-]{1,59}"
          title="请用小写字母开头，仅含小写字母、数字或短横线，至少两个字符" placeholder="例如，brand-copy" required></label>
        <label>工作指令<textarea name="instruction" rows="5" maxlength="2000" required></textarea></label>
        <button class="button primary" type="submit">创建智能体</button></form></div>`;
    }

    function historyList(list) {
      const records = list.results.map(r => `<article class="xl-entry"><div class="xl-between">
        <h3>${e(r.input || '所选商品 · ' + skill().name)}</h3>${r.adopted ? badge('已采用') : ''}</div>
        <p>${e(date(r.created_at))} · ${r.mode === 'chat' ? states[r.status] : '指令模式'}</p>
        ${r.usage ? `<p>${costNote(r.usage)}</p>` : ''}<div class="xl-actions">
          ${button('review', '查看与重试', r.id)}${button('remove', '删除记录', r.id, 'danger')}</div></article>`).join('');
      return `<section class="xl-card"><h2>${e(skill().name)} · 我的记录</h2>
        ${records || empty('还没有指令', '生成记录只对本人可见。', button('go', '去生成', 'chat'))}
        ${pager(list)}</section>`;
    }

    // Every async result belongs to a specific session, tab and selected skill.
    async function perform(work) {
      if (!account || current() !== account || busy || !active) return;
      const version = epoch;
      const valid = () => version === epoch && account && current() === account;
      busy = true;
      panel.setAttribute('inert', '');
      try {
        const after = await work();
        if (valid() && after) after();
      } catch (err) {
        if (valid()) failure(err);
      } finally {
        if (valid()) {
          busy = false;
          panel.removeAttribute('inert');
        }
      }
    }

    function submit(form, submitter) {
      const values = Object.fromEntries(new FormData(form));
      return perform(async () => {
        if (form.id === 'xlPricing') {
          if (values.daily_limit === '') values.daily_limit = null;
          await api(endpoint('model/'), 'PUT', {...values, enabled: true, version: Number(form.dataset.version)});
          return () => { toast('模型和预算已保存'); load(); };
        }
        if (form.dataset.reconcile) {
          if (!root.confirm('确认已核实服务商记录？本次结算会更新费用，不能重复核对。')) return;
          await api(endpoint('model/reconcile/'), 'POST', {...values, call_id: form.dataset.reconcile});
          return () => { toast('已按原单价结算'); load(); };
        }
        if (form.id === 'xlCompose') {
          input = values.input.trim();
          sku = values.sku;
          options = Object.fromEntries((skill().option_fields || [])
            .map(({name}) => [name, values[name]]).filter(([, value]) => value !== ''));
          const chosen = available().find(p => p.skuId === sku);
          if (sku && !chosen) throw new Error('请选择仍在使用的 SKU');
          if (!sku && !input) throw new Error('请填写任务材料或选择商品');
          const preview = submitter?.value === 'chat';
          // An old answer must never look like the outcome of a blocked or pending request.
          proposal = result = null;
          panel.querySelector('#xlProblem').hidden = true;
          panel.querySelector('.xl-preview').outerHTML = output();
          const payload = {
            request_id: preview ? root.crypto.randomUUID() : (requestId ||= root.crypto.randomUUID()),
            skill: code, mode: preview ? 'chat' : 'prompt', task: skill().task, input, options,
            product_id: chosen?.apiProductId || null, sku_id: sku || null
          };
          const data = await api(preview ? 'runs/preview/' : 'runs/', 'POST', payload);
          return () => {
            proposal = preview ? {info: data, payload} : null;
            result = preview ? null : data;
            if (!preview) {
              input = data.input;
              options = data.options || {};
            }
            requestId = null;
            panel.innerHTML = heading() + composer();
            if (root.matchMedia('(max-width: 1060px)').matches) {
              panel.querySelector('.xl-preview').scrollIntoView({block: 'start'});
            }
          };
        }
        if (form.id === 'xlSearch') {
          return () => { query = values.query; page = 1; edit = null; load(); };
        }
        if (form.id === 'xlEditor') {
          const {scope, ...fields} = values;
          if (scope && !available().some(p => p.skuId === scope)) throw new Error('请核对适用的 SKU');
          const publish = submitter?.value === 'publish';
          await api(edit ? 'items/' + edit.id + '/' : endpoint('items/'), edit ? 'PATCH' : 'POST',
            {...fields, valid_until: fields.valid_until || null, sku_id: scope || null, publish, ...(edit ? {version: edit.version} : {})});
          return () => { resetList(); result = null; toast(publish ? '知识已发布' : '草稿已保存'); load(); };
        }
        if (form.id === 'xlCreate') {
          const created = await api('skills/', 'POST', values);
          return () => { resetTask(); code = created.code; toast('已创建独立知识库'); load(); };
        }
        if (form.dataset.member) {
          await api(endpoint('grants/'), 'PUT', {
            version: Number(form.dataset.version), member_id: form.dataset.member, level: values.level
          });
          return () => { toast('权限已更新'); load(); };
        }
      });
    }

    function act(action, id) {
      return perform(async () => {
        if (action === 'go') return () => navigate('xiaoling', id);
        if (action === 'start') {
          if (!owner || !catalog.some(role => role.code === id)) return;
          const created = await api('skills/', 'POST', {code: id});
          return () => {
            resetTask();
            code = created.code;
            toast('已启用' + created.name + '，当前仅主账号可用');
            if (tab === 'chat') load();
            else navigate('xiaoling', 'chat');
          };
        }
        if (action === 'toggle') {
          const enabled = !skill().enabled;
          if (!enabled && !root.confirm('停用后将暂停该智能体的使用，保留资料与授权。确认停用？')) return;
          await api(endpoint(''), 'PATCH', {enabled, version: skill().version});
          return () => { resetTask(); load(); };
        }
        if (action === 'pause-model') {
          if (!root.confirm('暂停本智能体的模型调用？已生成的内容与用量记录仍会保留。')) return;
          await api(endpoint('model/'), 'PUT', {version: Number(id), enabled: false});
          return () => { toast('已停用模型，仍可生成指令'); load(); };
        }
        if (action === 'cancel-chat') {
          return () => { proposal = null; panel.innerHTML = heading() + composer(); };
        }
        if (action === 'send-chat' && proposal) {
          const payload = {...proposal.payload, preview_id: proposal.info.preview_id};
          const control = panel.querySelector('[data-xl="send-chat"]');
          control.textContent = '正在生成…';
          let data;
          try {
            data = await api('runs/', 'POST', payload);
          } catch (err) {
            if (control.isConnected) {
              control.textContent = '确认发送并生成';
              if ([400, 409, 429].includes(err.status)) {
                proposal = null;
                panel.querySelector('.xl-preview').outerHTML = output();
              }
            }
            throw err;
          }
          return () => {
            proposal = null;
            result = data;
            requestId = null;
            input = data.input;
            options = data.options || {};
            panel.innerHTML = heading() + composer();
            panel.querySelector('.xl-preview').scrollIntoView({block: 'nearest'});
          };
        }
        if (action === 'copy' || action === 'copy-reply' || action === 'adopt') {
          const runPath = 'runs/' + result.id + '/';
          const checked = action !== 'adopt' ? await api(runPath) : await api(runPath + 'adopt/', 'POST', {});
          return () => {
            result = checked;
            const text = action === 'copy-reply' ? checked.answer?.reply_ms : checked.prompt || answerText(checked.answer);
            if (action !== 'adopt' && text) {
              if (navigator.clipboard) navigator.clipboard.writeText(text)
                .then(() => toast('已复制'), () => toast('请在预览中手动复制'));
              else toast('请在预览中手动复制');
            }
            panel.innerHTML = heading() + composer();
          };
        }
        if (action === 'review') {
          const data = await api('runs/' + id + '/');
          return () => {
            sku = data.sku_id || ''; input = data.input; options = data.options || {};
            result = data; requestId = null;
            navigate('xiaoling', 'chat');
          };
        }
        if (action === 'remove') {
          if (!root.confirm('确认删除这条个人记录？知识库不受影响。')) return;
          await api('runs/' + id + '/', 'DELETE', {});
          return () => { result = null; page = 1; load(); };
        }
        const item = rows.find(r => r.id === id);
        if (['publish', 'disable', 'delete', 'restore'].includes(action) && item) {
          if (action === 'delete' && !root.confirm('将「' + item.title + '」移入回收站？新指令将立即停止引用。')) return;
          const remove = action === 'delete';
          await api('items/' + id + '/' + (remove ? '' : action + '/'), remove ? 'DELETE' : 'POST', {version: item.version});
          return () => { edit = result = null; page = 1; toast('知识状态已更新'); load(); };
        }
        return () => {
          if (action === 'reset') resetTask();
          if (action === 'trash') { trash = !trash; query = ''; page = 1; }
          if (action === 'next') ++page;
          if (action === 'prev') page = Math.max(1, page - 1);
          edit = action === 'edit' ? item : null;
          if (action === 'refresh') proposal = result = null;
          load().then(() => { if (edit) panel.querySelector('[name="title"]')?.focus(); });
        };
      });
    }

    for (const container of [panel, side]) {
      container.addEventListener('click', event => {
        const control = event.target.closest('[data-xl]');
        if (control) act(control.dataset.xl, control.dataset.value);
      });
    }
    panel.addEventListener('submit', event => {
      event.preventDefault();
      submit(event.target, event.submitter);
    });
    panel.addEventListener('change', event => {
      if (event.target.form?.id === 'xlPricing' && event.target.name === 'provider_id') {
        for (const key of ['input_price', 'cached_price', 'output_price']) event.target.form.elements[key].value = '';
      }
      if (event.target.id === 'xlSkill') {
        const selectedSku = sku;
        resetTask();
        code = event.target.value;
        if (tab === 'chat') sku = selectedSku;
        load();
      }
    });
    panel.addEventListener('input', event => {
      if (event.target.form?.id !== 'xlCompose') return;
      if (event.target.name === 'input') input = event.target.value;
      if (event.target.name === 'sku') sku = event.target.value;
      if (event.target.hasAttribute('data-xl-option')) options[event.target.name] = event.target.value;
      panel.querySelector('#xlProblem').hidden = true;
      requestId = null;
      if (result || proposal) {
        proposal = result = null;
        panel.querySelector('.xl-preview').outerHTML = output();
      }
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden || !account || busy) return;
      if (!active || tab === 'chat' || tab === 'history') load();
    });

    return {
      sync,
      canDraft: product => eligible(product) && skills.some(s => s.code === 'copywriting' && s.enabled),
      openSku(product) {
        if (!eligible(product)) return;
        resetTask();
        code = 'copywriting';
        sku = product.skuId;
        navigate('xiaoling', 'chat');
      }
    };
  }

  root.createXiaolingDesk = createXiaolingDesk;
})(globalThis);
