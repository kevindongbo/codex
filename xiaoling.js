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
    const tabs = {chat: '内容生成', knowledge: '知识库', imports: '批量导入', history: '个人历史', versions: '指令版本', skills: '智能体管理', model: '模型与费用', pilot: '试点评估'};
    const managing = () => tab === 'skills' || tab === 'model' || tab === 'pilot';
    let proposal = null;
    const access = {none: '未授权', use: '使用', edit: '维护草稿', publish: '发布与撤回', manage: '角色负责人', owner: '主账号'};
    let revisions = null, transfer = null, incoming = '', archived = [];
    let account = '', active = false, tab = '', epoch = 0, busy = false;
    let day, activity, checking = false, loading = false, dirty = false;
    let skills = [], catalog = [], options = {}, owner = false, code = '', sku = '', input = '', result = null;
    let rows = [], page = 1, trash = false, query = '', edit = null, requestId = null;
    const skill = () => skills.find(s => s.code === code);
    const canVersion = () => skill()?.enabled && ['owner', 'manage'].includes(skill().level);
    const editable = () => publisher() || skill()?.level === 'edit';
    const publisher = () => ['owner', 'manage', 'publish'].includes(skill()?.level);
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

    const importer = root.createXiaolingImports?.({
      api, endpoint, skill, publisher, e, button, badge, date, empty, pager, productOptions, compareText, panel, toast,
      render: body => { panel.innerHTML = heading() + body; },
      reload: () => { resetList(); load(); },
    });

    function productOptions(value, placeholder) {
      const choices = available();
      const missing = value && !choices.some(p => p.skuId === value);
      return option('', placeholder, value) + (missing ? option(value, '原 SKU 已不可用，请重新选择', value) : '') +
        choices.map(p => option(p.skuId, p.name + ' · ' + p.sku, value)).join('');
    }

    function resetTask() {
      revisions = transfer = null;
      incoming = '';
      sku = input = '';
      options = {};
      proposal = result = edit = requestId = null;
      resetList();
    }

    function resetList() {
      importer?.clear();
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
        loading = dirty = false;
        account = next;
        active = false;
        owner = busy = false;
        code = tab = '';
        skills = [];
        catalog = [];
        archived = [];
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
        loading = dirty = false;
        importer?.clear();
        busy = false;
        panel.replaceChildren();
        proposal = edit = result = transfer = revisions = null;
        if (incoming) resetTask();
      }
      active = visible;
      if (entering) {
        proposal = transfer = revisions = null;
        if (incoming && nextTab !== 'chat') resetTask();
        resetList();
        tab = nextTab;
      }
      if (changed || entering) load();
    }

    function updateProfile(profile) {
      const old = skill();
      day = profile.day;
      activity = profile.activity;
      skills = profile.skills;
      owner = profile.can_manage;
      catalog = owner ? (profile.available || []) : [];
      archived = owner ? (profile.archived || []) : [];
      nav.hidden = !owner && !skills.length;
      if (!skill() || (!skill().enabled && !managing())) {
        const next = skills.find(s => s.enabled) || skills[0];
        if (code !== next?.code) resetTask();
        code = next?.code || '';
      }
      if (incoming && !skills.some(s => s.code === 'short-video' && s.enabled)) resetTask();
      if (old && (old.kb_revision !== skill()?.kb_revision || old.level !== skill()?.level ||
          old.skill_version !== skill()?.skill_version || old.can_chat !== skill()?.can_chat)) {
        if (incoming) resetTask();
        transfer = null;
        proposal = result = null;
        edit = null;
        requestId = null;
      }
      refreshRows();
    }

    function sidebar() {
      const icons = {chat: '✎', knowledge: '▤', imports: '⇩', history: '◷', versions: '≡', skills: '⚙', model: '◫', pilot: '◎'};
      const links = Object.entries(tabs).filter(([key]) =>
        key === 'versions' ? canVersion() :
        ['model', 'pilot'].includes(key) ? owner && skills.length : key === 'skills' ? owner : skill()?.enabled && (!['knowledge', 'imports'].includes(key) || editable()));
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

    async function load(snapshot) {
      const version = ++epoch;
      loading = true;
      dirty = false;
      const valid = () => version === epoch && account && current() === account;
      busy = false;
      panel.removeAttribute('inert');
      if (active) panel.innerHTML = empty('加载中', '正在核对智能体权限与资料版本…');
      try {
        const profile = snapshot || await api('skills/');
        if (!valid()) return;
        updateProfile(profile);
        if (!active) return;
        if (nav.hidden) {
          resetTask();
          side.replaceChildren();
          toast('当前账号尚未获授权');
          return navigate('products');
        }
        if ((['knowledge', 'imports'].includes(tab) && !editable()) || (tab === 'versions' && !canVersion()) ||
            (managing() && !owner)) return navigate('xiaoling', 'chat');
        sidebar();
        if (!skills.length || (!skill()?.enabled && !managing())) {
          panel.innerHTML = heading() + catalogCards() + recycleBin() + (skills.length ?
            empty('当前没有已启用的智能体', '进入管理中心重新启用已有智能体。', button('go', '智能体管理', 'skills')) : '');
          return;
        }
        let body;
        if (tab === 'knowledge') {
          const list = await api(endpoint('items/') + '?page=' + page + '&deleted=' + Number(trash) + '&q=' + encodeURIComponent(query));
          if (!valid()) return;
          rows = list.results;
          body = library(list);
        } else if (tab === 'imports') {
          if (!importer) {
            panel.innerHTML = heading() + empty('导入组件加载失败', '请重新加载网页后再试。');
            return;
          }
          importer.clear();
          const list = await api(endpoint('imports/') + '?page=' + page);
          if (!valid()) return;
          body = importer.home(list);
        } else if (tab === 'history') {
          const list = await api('runs/?skill=' + encodeURIComponent(code) + '&page=' + page);
          if (!valid()) return;
          body = historyList(list);
        } else if (tab === 'versions') {
          const state = await api(endpoint('versions/'));
          if (!valid()) return;
          revisions = state;
          body = revisionPage();
        } else if (tab === 'pilot') {
          const report = await api('pilot/');
          if (!valid()) return;
          body = pilotPage(report);
        } else if (tab === 'model') {
          const report = await api(endpoint('model/'));
          if (!valid()) return;
          body = modelSettings(report);
        } else if (tab === 'skills') {
          const grants = await api(endpoint('grants/'));
          if (!valid()) return;
          body = catalogCards() + management(grants) + recycleBin();
        } else {
          body = transfer ? transferPage() : composer();
        }
        panel.innerHTML = heading() + body;
      } catch (err) {
        if (!valid()) return;
        if (active) panel.innerHTML = empty('暂时无法加载小灵', '请检查团队连接后重试。', button('refresh', '重试'));
        if (active || err.status === 401) failure(err);
      } finally {
        if (valid()) loading = false;
      }
    }

    const usd = amount => 'US$' + String(amount ?? '0').replace(/(\.\d{2,}?)0+$/, '$1');
    const states = {pending: '调用中', uncertain: '待核对', failed: '未生成', success: '已完成',
      completed: '已完成', outdated: '已失效'};

    function recycleBin() {
      if (!owner || !archived.length) return '';
      return `<section class="xl-card xl-bin"><h2>智能体回收站</h2>
        <p>恢复后默认停用，须重新核对成员权限和模型配置。已删除的知识条目不会一并恢复。</p>
        ${archived.map(a => `<div class="xl-between xl-entry"><strong>${e(a.name)}</strong>
          ${button('restore-agent', '恢复到停用状态', a.code)}</div>`).join('')}</section>`;
    }

    function revisionKey() {
      return {version: revisions.version, draft_revision: revisions.draft_revision};
    }

    function sampleForRole() {
      if (code === 'video-prompt') return '01 | 0-3 | 拿起帆布包\n02 | 3-15 | 背起包出门';
      if (code === 'creator-ops') return 'Nak';
      return '帆布托特包，两个外袋，通勤时能快速找到钥匙。';
    }

    function compareText(previous, next) {
      // Preserve whole Unicode characters even at a boundary between two emoji.
      const a = Array.from(previous), b = Array.from(next);
      let start = 0, end = 0;
      while (start < Math.min(a.length, b.length) && a[start] === b[start]) start++;
      while (end < Math.min(a.length, b.length) - start && a[a.length - end - 1] === b[b.length - end - 1]) end++;
      const part = (s, tag) => {
        const changed = s.slice(start, s.length - end).join('');
        return e(s.slice(0, start).join('')) + (changed ? `<${tag}>${e(changed)}</${tag}>` : '') +
          e(s.slice(s.length - end).join(''));
      };
      return `<div class="xl-change">${part(a, 'del')}</div><div class="xl-change">${part(b, 'ins')}</div>`;
    }

    function revisionPage(test = null, sample = sampleForRole()) {
      const {draft, version, history, instruction} = revisions;
      const hasTest = Boolean(draft?.tested_at);
      const status = !draft ? '尚无草稿' : hasTest ? '已试跑' : '待试跑';
      const note = code === 'video-prompt' ? '按 15 秒试跑，请提供从 0 到 15 秒的连续分镜。' :
        code === 'short-video' ? '试跑采用 15 秒日常通勤场景。' : code === 'creator-ops' ? '试跑按回复理解处理，请先移除个人信息。' : '';
      return `<div class="xl-grid xl-versions"><div class="xl-stack">
        <form class="xl-card" id="xlDraft">
          <div class="xl-between"><h2>${e(skill().name)} · 工作指令</h2>${badge('已发布 v' + version)}</div>
          <p>团队使用发布版。保存只更新本角色的共享草稿，发布后新任务才会使用新版。</p>
          <label>${draft?.from_version ? '基于 v' + draft.from_version + ' 的草稿' : '编辑草稿'}
            <textarea name="instruction" rows="8" required maxlength="2000">${e(draft?.instruction ?? instruction)}</textarea></label>
          <div class="xl-between"><span class="xl-badge" id="xlDraftStatus">${status}</span>
          <div class="xl-actions">${draft ? button('discard-version', '放弃草稿') : ''}
            <button type="submit" class="button primary" disabled>保存草稿</button></div></div>
          <p id="xlProblem" role="alert" hidden></p>
        </form>
        ${draft ? `<form id="xlTrial" class="xl-card">
          <h2>试跑草稿</h2><p>用本库有效知识组装指令，不调用模型，也不写入个人历史。${note}</p>
          <label>测试材料<textarea name="input" rows="3" maxlength="${code === 'video-prompt' ? 12000 : 2000}" required>${e(sample)}</textarea></label>
          <div class="xl-actions"><button type="submit" class="button secondary">试跑指令</button>
            ${hasTest ? button('publish-version', '发布 v' + (version + 1), '', 'primary') : ''}</div>
          ${test ? `<div id="xlTrialResult"><h3>试跑结果 · 引用 ${test.citations.length} 条</h3>
            <pre>${e(test.prompt)}</pre></div>` : ''}</form>` : ''}
        </div><div class="xl-stack">
          <section class="xl-card"><h2>${draft ? '对比发布版与草稿' : '当前发布版'}</h2>
          ${draft ? `<p>上方为 v${version}，下方为已保存的草稿。标记显示改动范围。</p>${compareText(instruction, draft.instruction)}` :
            `<div class="xl-change">${e(instruction)}</div>`}</section>
          <section class="xl-card"><h2>发布记录</h2><p>选择旧版可生成回退草稿。试跑并发布后会新增一版，原记录保留。</p>
          ${history.map(v => `<details class="xl-revision"><summary>v${v.number} · ${e(date(v.created_at))}
            ${v.number === version ? ' · 使用中' : ''}${v.from_version ? ' · 源自 v' + v.from_version : ''}</summary>
            ${v.number === version ? `<div class="xl-change">${e(v.instruction)}</div>` :
              `<p>当前 v${version} 与历史 v${v.number}</p>${compareText(instruction, v.instruction)}
                ${button('restore-version', '载入 v' + v.number + ' 为草稿', v.number)}`}</details>`).join('')}
          </section>
        </div></div>`;
    }

    function showRevision(state, message, trial, sample) {
      revisions = state;
      panel.innerHTML = heading() + revisionPage(trial, sample);
      if (trial) panel.querySelector('#xlTrialResult').scrollIntoView({block: 'nearest'});
      if (message) toast(message);
    }

    function destinations() {
      return ['video-prompt', 'copywriting', 'creator-ops']
        .map(key => skills.find(s => s.code === key && s.enabled)).filter(Boolean);
    }

    function transferPage() {
      const {source, selection, preview} = transfer;
      const shots = source.answer?.shots;
      const fixed = preview ? 'disabled' : '';
      const choices = destinations().map(s => option(s.code, s.name, selection.target)).join('');
      const controls = shots ? shots.map(row => `<div class="xl-shot"><label class="xl-check">
        <input type="checkbox" name="shots" value="${row.number}" ${selection.shots.includes(row.number) ? 'checked' : ''}>
        <span><strong>第 ${row.number} 镜 · ${row.start}–${row.end} 秒</strong>${e(row.text)}</span></label>
        <details class="xl-excerpt" ${selection.excerpts?.[row.number] ? 'open' : ''}>
          <summary>只交接一段原文</summary>
          <label>可删减开头和结尾，保留连续原文
            <textarea name="excerpt-${row.number}" rows="2" maxlength="12000">${e(selection.excerpts?.[row.number] ??
              row.text.replace(/\r\n?|[\n\u0085\u2028\u2029]/g, ' ').trim())}</textarea></label>
        </details></div>`).join('') :
        `<label>已确认的内容<textarea name="manual" rows="6" required maxlength="12000"
          placeholder="02 | 3-15 | 背起帆布包出门">${e(selection.manual || '')}</textarea></label>
          <p>交给视频提示词时，每行保留原镜号、起止秒数与动作，原片长 ${source.options.duration_seconds} 秒。交给标题文案或达人运营时，可直接粘贴核准的句子。</p>`;
      const check = (name, label) => `<label class="xl-check"><input type="checkbox" name="${name}"
        ${selection[name] ? 'checked' : ''}><span>${label}</span></label>`;
      const opts = preview?.payload.options || {};
      const product = Object.entries(preview?.product || {}).map(([k, v]) => e(k) + ' · ' + e(v)).join('　');
      const settings = opts.duration_seconds ? `<h3>拍摄要求</h3>
        <p>${opts.duration_seconds} 秒 · ${e(opts.aspect_ratio)} · ${opts.voiceover === 'none' ? '无口播' : '马来语口播'} ·
        ${opts.subtitles === 'none' ? '无字幕' : '马来语字幕'}${opts.focus_shot ? ' · 仅第 ' + opts.focus_shot + ' 镜' : ''}</p>
        <p>${e(opts.constraints)} · ${e(opts.script_version)}</p>` : '';
      return `<div class="xl-grid xl-transfer"><form id="xlTransfer" class="xl-card">
        <div class="xl-between"><h2>交接脚本</h2>${badge('短视频脚本 v' + source.skill_version)}</div>
        <fieldset ${fixed}>
          <label>交给哪个智能体<select name="target">${choices}</select></label>
          <h3>${shots ? '勾选要交接的镜头' : '填写要交接的镜头'}</h3>
          ${controls}
          ${source.sku_id ? check('include_product', '附带原商品名称、SKU 和公开规格') : ''}
          ${source.options.constraints ? `<div id="xlCarryRules" ${selection.target === 'video-prompt' ? '' : 'hidden'}>
            ${check('include_constraints', '附带原拍摄限制 · ' + e(source.options.constraints))}</div>` : ''}
        </fieldset>
        <p>先核对商品事实并去除隐私信息。不会自动携带原指令、知识库原文或历史对话。</p>
        <p id="xlProblem" role="alert" hidden></p>
        <div class="xl-actions">${preview ? button('edit-transfer', '重新选择') :
          '<button type="submit" class="button primary">预览交接</button>'}${button('cancel-transfer', '取消交接')}</div>
      </form><section class="xl-card xl-preview">
        ${preview ? `<div class="xl-between"><h2>交接预览</h2>${badge('交给' + preview.target)}</div>
          <p>以下材料只会填入你的目标工作区。确认后仍需手动选择生成方式。</p>
          <pre>${e(preview.payload.input)}</pre>${settings}
          <h3>商品资料</h3><p>${product || '未附带商品'}</p>
          <p>预览在 ${e(date(preview.expires_at))} 前有效。确认交接不会调用模型。</p>
          ${button('confirm-transfer', '确认交给' + preview.target, '', 'primary')}` :
          empty('待核对交接内容', '选择镜头后在这里查看将带入的材料。目标智能体只检索自己的知识库。')}
      </section></div>`;
    }

    function showTransfer() {
      panel.innerHTML = heading() + transferPage();
      panel.querySelector(transfer.preview ? '.xl-preview' : '#xlTransfer').scrollIntoView({block: 'nearest'});
    }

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
        '模型结果 · ' + states[result.status] : '指令预览'}</h2>${badge('Skill v' + result.skill_version + ' · 知识库 v' + result.kb_revision)}</div>
        ${result.usage ? `<p>${costNote(result.usage)}</p>` : ''}
        ${result.missing_fields?.length ? `<p class="xl-warning">待补充 · ${e(result.missing_fields.join('、'))}</p>` : ''}
        ${result.warnings.map(w => `<p class="xl-warning">${e(w)}</p>`).join('')}
        ${text ? `<pre tabindex="0">${e(text)}</pre><div class="xl-actions">
          ${button('copy', chat ? '复制结果' : '复制指令', '', 'primary')}
          ${result.answer?.reply_ms ? button('copy-reply', '只复制私信') : ''}
          ${code === 'short-video' && result.status === 'completed' && result.skill_version === skill().skill_version &&
            destinations().length ? button('open-transfer', '交接脚本') : ''}
          ${result.adopted ? badge('已采用') : button('adopt', '标记采用')}</div>` : ''}
        ${sources ? `<h3>本次引用</h3><ul>${sources}</ul>` : ''}
        ${text && result.status === 'completed' ? assessment(chat) : ''}</section>`;
    }

    function assessment(chat) {
      const mark = result.assessment;
      const choices = (yes, no, value) => option('', '请选择', '') +
        option('yes', yes, value === true ? 'yes' : null) + option('no', no, value === false ? 'no' : null);
      const found = result.citations.length;
      return `<details class="xl-assessment"><summary>${mark ? '查看或修改试点评估' : '参与试点评估'}</summary>
        <p>评估只计入团队汇总，主账号无法查看他人的材料和回答。</p>
        ${found ? `<h3>检索到的候选资料</h3><ul>${result.citations.map(c =>
          `<li>${e(c.title)} · 修订 ${e(c.version)}</li>`).join('')}</ul>` : '<p>未检索到资料，计为未命中。</p>'}
        <form id="xlAssessment">
          ${found ? `<label>候选资料是否命中问题<select required name="hit">${choices('正确命中', '未命中', mark?.hit)}</select></label>` : ''}
          ${chat ? `<label>回答内容是否正确<select required name="correct">${choices('正确', '有误', mark?.correct)}</select></label>
            <label>无依据的陈述有几处<input name="unsupported" type="number" min="0" max="999" step="1"
              required placeholder="逐条核对后填写，未发现填 0" value="${mark?.unsupported_claims ?? ''}"></label>` :
            '<p>指令模式只评估检索结果。</p>'}
          <button class="button secondary" type="submit">保存评估</button>
        </form></details>`;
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
            ${metric('已采用', prompt.adopted)}</dl></section>`;
      }).join('');
    }

    function pilotPage(report) {
      return `<section class="xl-card xl-pilot">
        <h2>团队评估汇总</h2>
        <p>只统计成员在结果页主动保存的评估。每条记录计一次，删除个人记录会移除评分。平均费用和耗时只计算已评分的模型回答。</p>
        ${skill()?.enabled ? `<form id="xlProbe"><h3>试查知识 · ${e(skill().name)}</h3>
          <p>只查当前智能体的已发布知识，不调用模型，不写入个人历史。</p>
          <div class="xl-probe-fields"><label>适用范围<select name="scope">${productOptions('', '只查通用知识')}</select></label>
          <label>测试问题<input name="query" maxlength="2000" required placeholder="例如，帆布包的肩带怎么展示？"></label>
          <button type="submit" class="button primary">查看命中</button></div>
          <p id="xlProblem" role="alert" hidden></p><div id="xlProbeResult" aria-live="polite"></div>
        </form>` : ''}</section><div class="xl-grid xl-pilot-cards">${pilotCards(report)}</div>`;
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
          const lock = incoming && ['duration_seconds', 'script_version'].includes(field.name);
          control = `<input type="${e(field.type)}" ${attrs} ${limits} ${lock ? 'readonly' : ''} value="${e(value)}" placeholder="${e(field.placeholder)}">`;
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
      const note = incoming ? '已带入确认的脚本片段。可调整目标参数，换镜头或商品请重新交接。' :
        shots ? '每行一镜，按「镜号 | 起止秒数 | 画面动作」填写，从 0 秒连续到总时长。留空重做镜号即处理全部镜头。' :
        creator ? '请先移除姓名、地址和联系方式。只填本次已核实的合作条件，未知项留空。有效期按马来西亚日期判断。' : '';
      return `<div class="xl-grid"><form class="xl-card" id="xlCompose">
        <div class="xl-between"><h2>${e(name)}</h2>${badge(skill().can_chat ? '可使用 ChatGPT' : '指令模式')}</div>
        ${incoming ? '<p class="xl-origin">来自短视频脚本 · 仅包含已确认的交接内容</p>' : ''}
        <label>商品与规格<select id="xlSku" name="sku" ${incoming ? 'disabled' : ''}>${productOptions(sku, '不关联商品，直接填写材料')}</select></label>
        <label>${label}<textarea name="input" rows="${shots ? 5 : 4}" maxlength="${shots ? 12000 : 2000}"
          ${incoming ? 'readonly' : ''} ${shots || creator ? 'required' : ''} placeholder="${e(placeholder)}">${e(input)}</textarea></label>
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
        <div class="xl-actions">${button('go', '批量导入', 'imports')}${button('trash', trash ? '返回知识库' : '回收站')}</div></div>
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
        ${['none', 'use', 'edit', 'publish', 'manage'].map(key => option(key, access[key], m.level)).join('')}</select>
        <button class="button secondary" type="submit">保存</button></form>`).join('');
      return `<div class="xl-grid"><section class="xl-card">
        <div class="xl-between"><h2>${e(skill().name)}</h2>${badge(skill().enabled ? '已启用' : '已停用')}</div>
        <p>${e(code)} · Skill v${skill().skill_version} · 知识库 v${skill().kb_revision}</p>
        <div class="xl-actions">${button('toggle', skill().enabled ? '停用智能体' : '重新启用')}
          ${canVersion() ? button('go', '管理指令版本', 'versions') : ''}
          ${button('recycle-agent', '移入回收站', '', 'danger')}</div>
        <h3>成员权限</h3><p>使用者可生成内容。维护员可编辑知识草稿。发布者还可发布、删除和恢复知识。角色负责人另可修改、试跑、发布和回退本角色指令。</p>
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
        <p>${e(date(r.created_at))} · Skill v${e(r.skill_version)} · ${r.mode === 'chat' || r.status === 'outdated' ? states[r.status] : '指令模式'}</p>
        ${r.usage ? `<p>${costNote(r.usage)}</p>` : ''}<div class="xl-actions">
          ${button('review', '查看与重试', r.id)}${button('remove', '删除记录', r.id, 'danger')}</div></article>`).join('');
      return `<section class="xl-card"><h2>${e(skill().name)} · 我的记录</h2>
        ${records || empty('还没有指令', '生成记录只对本人可见。', button('go', '去生成', 'chat'))}
        ${pager(list)}</section>`;
    }

    // Every async result belongs to a specific session, tab and selected skill.
    async function perform(work) {
      if (!account || current() !== account || busy || !active) return;
      const version = ++epoch;
      loading = false;
      const valid = () => version === epoch && account && current() === account;
      busy = true;
      panel.setAttribute('inert', '');
      try {
        const after = await work(valid);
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
      if (tab === 'imports') return perform(valid => importer.submit(form, valid));
      const values = Object.fromEntries(new FormData(form));
      return perform(async () => {
        if (form.id === 'xlAssessment' && result) {
          const scores = {version: result.assessment?.version || 0, hit: values.hit === 'yes'};
          if (result.mode === 'chat') {
            scores.correct = values.correct === 'yes';
            scores.unsupported_claims = Number(values.unsupported);
          }
          const saved = await api('runs/' + result.id + '/assessment/', 'PUT', scores);
          return () => {
            result = saved;
            panel.querySelector('.xl-preview').outerHTML = output();
            toast('已保存试点评估');
          };
        }
        if (form.id === 'xlProbe') {
          const chosen = available().find(p => p.skuId === values.scope);
          if (values.scope && !chosen) throw new Error('请重新选择有效商品');
          panel.querySelector('#xlProbeResult').replaceChildren();
          panel.querySelector('#xlProblem').hidden = true;
          const matches = await api(endpoint('search/'), 'POST', {
            input: values.query, product_id: chosen?.apiProductId || null, sku_id: chosen?.skuId || null,
          });
          return () => {
            panel.querySelector('#xlProbeResult').innerHTML = matches.results.map(hit =>
              `<article class="xl-entry"><h3>${e(hit.title)} · 修订 ${hit.version}</h3>
                <p class="xl-body">${e(hit.body)}</p><p>${e(hit.source)}</p></article>`).join('') ||
              '<p>没有命中当前范围的已发布知识。</p>';
          };
        }
        if (form.id === 'xlDraft') {
          const next = await api(endpoint('versions/'), 'POST', {...revisionKey(), instruction: values.instruction});
          return () => showRevision(next, '草稿已保存，团队仍使用当前发布版');
        }
        if (form.id === 'xlTrial') {
          const trial = await api(endpoint('versions/try/'), 'POST', {...revisionKey(), input: values.input});
          return () => {
            revisions.draft.tested_at = true;
            showRevision(revisions, '指令试跑完成，未调用模型', trial, values.input);
          };
        }
        if (form.id === 'xlTransfer' && transfer && !transfer.preview) {
          const selection = {target: values.target, source_id: transfer.source.id,
            shots: new FormData(form).getAll('shots').map(Number), manual: values.manual || '',
            excerpts: {},
            include_product: Boolean(values.include_product),
            include_constraints: values.target === 'video-prompt' && Boolean(values.include_constraints)};
          for (const number of selection.shots) {
            const field = form.elements.namedItem('excerpt-' + number);
            if (field.value !== field.defaultValue || transfer.selection.excerpts?.[number]) {
              if (!field.value.trim()) throw new Error('请保留一段原文，或取消选中对应镜头');
              selection.excerpts[number] = field.value.trim();
            }
          }
          const preview = await api('handoffs/', 'POST', selection);
          return () => { transfer = {...transfer, selection, preview}; showTransfer(); };
        }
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
          if (!incoming) sku = values.sku;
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
            ...(incoming ? {handoff_id: incoming} : {}),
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
        if (tab === 'imports' && action.startsWith('import-')) return importer.act(action, id);
        if (action === 'go') return () => navigate('xiaoling', id);
        if (action === 'open-transfer') {
          const source = await api('runs/' + result.id + '/');
          if (source.status !== 'completed' || source.skill_version !== skill().skill_version) {
            return () => { result = source; panel.innerHTML = heading() + composer(); toast('脚本已变化，请重新生成'); };
          }
          return () => {
            transfer = {source, selection: {target: destinations()[0].code, shots: []}, preview: null};
            showTransfer();
          };
        }
        if (action === 'cancel-transfer' || action === 'edit-transfer') {
          if (transfer.preview) await api('handoffs/' + transfer.preview.id + '/', 'DELETE', {});
          return () => {
            if (action === 'edit-transfer') { transfer.preview = null; showTransfer(); }
            else { transfer = null; panel.innerHTML = heading() + composer(); }
          };
        }
        if (action === 'confirm-transfer' && transfer?.preview) {
          const {preview} = transfer;
          const next = await api('handoffs/' + preview.id + '/confirm/', 'POST', {payload: preview.payload});
          return () => {
            resetTask();
            code = next.skill;
            sku = next.sku_id || '';
            options = next.options || {};
            input = next.input;
            incoming = next.handoff_id;
            toast('已带入目标工作区，未调用模型');
            load();
          };
        }
        if (action === 'restore-version' || action === 'discard-version' || action === 'publish-version') {
          const restore = action === 'restore-version';
          const publish = action === 'publish-version';
          const question = restore ? '将 v' + id + ' 载入为草稿？会替换当前草稿，发布版保持不变。' :
            publish ? '确认发布工作指令？此后该智能体的新任务会使用新版。' : '放弃当前草稿？团队仍使用原发布版。';
          if (!root.confirm(question)) return;
          const path = restore ? 'versions/' : publish ? 'publish/' : 'versions/discard/';
          const next = await api(endpoint(path), 'POST', {...revisionKey(), ...(restore ? {from_version: Number(id)} : {})});
          return () => {
            if (publish) { result = proposal = requestId = null; skill().skill_version = next.version; }
            showRevision(next, restore ? '已载入，请试跑后发布' : publish ? '已发布 v' + next.version : '草稿已放弃');
          };
        }
        if (action === 'recycle-agent') {
          const impact = await api(endpoint('impact/'));
          if (!root.confirm(`将「${impact.name}」移入回收站？\n${impact.items} 条知识，${impact.members} 名授权成员，${impact.runs} 条个人记录，${impact.pending} 笔未结算请求。\n撤销成员权限并暂停模型，保留知识和历史。恢复后需重新授权。`)) return;
          await api(endpoint('recycle/'), 'POST', {confirmation: impact.confirmation});
          return () => { resetTask(); toast('智能体已移入回收站'); load(); };
        }
        if (action === 'restore-agent') {
          const entry = archived.find(a => a.code === id);
          if (!entry || !root.confirm('恢复「' + entry.name + '」？恢复后保持停用，不恢复成员授权。')) return;
          await api('skills/' + encodeURIComponent(id) + '/restore/', 'POST', {version: entry.version});
          return () => {
            resetTask(); code = id; toast('已恢复，当前处于停用状态');
            if (tab === 'skills') load(); else navigate('xiaoling', 'skills');
          };
        }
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
            incoming = data.handoff_id || '';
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
          if (action === 'refresh') proposal = result = transfer = null;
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
      if (event.target.form?.id === 'xlProbe') panel.querySelector('#xlProbeResult').replaceChildren();
      if (tab === 'imports') importer?.change(event.target);
      if (event.target.form?.id === 'xlTransfer' && event.target.name === 'target') {
        const rules = panel.querySelector('#xlCarryRules');
        if (rules) rules.hidden = event.target.value !== 'video-prompt';
      }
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
      if (event.target.form?.id === 'xlProbe') panel.querySelector('#xlProbeResult').replaceChildren();
      if (['xlEditor', 'xlPricing', 'xlImport'].includes(event.target.form?.id)) dirty = true;
      if (event.target.form?.id === 'xlDraft') {
        dirty = event.target.value !== (revisions.draft?.instruction ?? revisions.instruction);
        event.target.form.querySelector('button[type=submit]').disabled = !dirty;
        const actions = panel.querySelector('#xlTrial');
        if (actions) actions.hidden = dirty;
        panel.querySelector('#xlProblem').hidden = true;
        panel.querySelector('#xlDraftStatus').textContent = dirty ? '有未保存修改' :
          !revisions.draft ? '尚无草稿' : revisions.draft.tested_at ? '已试跑' : '待试跑';
      }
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
    // Only compare role and revision metadata. Do not push personal records into ERP sync.
    async function checkForChanges() {
      if (document.hidden || !account || checking || busy || loading || account !== current()) return;
      const version = epoch;
      const valid = () => version === epoch && account === current() && !busy && !loading;
      checking = true;
      try {
        const profile = await api('skills/');
        if (!valid()) return;
        const find = role => profile.skills.find(s => s.code === role);
        const next = find(code);
        const changed = (a, b) => ['level', 'enabled', 'version', 'kb_revision', 'skill_version', 'can_chat',
          'model_version', 'draft_revision'].some(key => a?.[key] !== b?.[key]);
        const accessChanged = owner !== profile.can_manage || skill()?.level !== next?.level ||
          skill()?.enabled !== next?.enabled;
        const activeChanged = day !== profile.day || changed(skill(), next);
        const sourceChanged = (incoming || transfer) &&
          (day !== profile.day || skills.some(s => changed(s, find(s.code))));
        const catalogChanged = JSON.stringify(catalog) !== JSON.stringify(profile.available || []) ||
          JSON.stringify(archived) !== JSON.stringify(profile.archived || []) ||
          JSON.stringify(skills.map(s => s.code)) !== JSON.stringify(profile.skills.map(s => s.code));
        const historyChanged = activity !== profile.activity;
        if (!active) {
          if (accessChanged || activeChanged || catalogChanged) updateProfile(profile);
          return;
        }
        if (accessChanged || sourceChanged) {
          resetTask();
          return load(profile);
        }
        const editing = dirty && panel.querySelector('#xlEditor, #xlDraft, #xlPricing, #xlImport');
        if ((activeChanged || catalogChanged) && editing) {
          // Keep local edits. Each write still carries the original expected version.
          if (!panel.querySelector('#xlStale')) {
            const notice = document.createElement('p');
            notice.id = 'xlStale';
            notice.setAttribute('role', 'alert');
            notice.textContent = '其他设备已更新资料。已保留当前输入，请先复制未保存的修改，再刷新核对。';
            panel.querySelector('.xl-heading')?.after(notice);
            if (tab === 'knowledge') panel.querySelector('.xl-library > section')?.setAttribute('hidden', '');
          }
          return;
        }
        if (activeChanged || catalogChanged || (historyChanged && tab === 'history')) {
          if (tab === 'chat') {
            const form = panel.querySelector('#xlCompose');
            if (form && !incoming) {
              const data = new FormData(form);
              input = data.get('input') || '';
              sku = data.get('sku') || '';
              options = Object.fromEntries((skill()?.option_fields || []).filter(f => data.has(f.name))
                .map(f => [f.name, data.get(f.name)]));
            }
            if (activeChanged) result = proposal = null;
          }
          return load(profile);
        }
        if (tab === 'pilot' && owner) {
          const report = await api('pilot/');
          if (!valid()) return;
          const cards = panel.querySelector('.xl-pilot-cards');
          if (cards) cards.innerHTML = pilotCards(report);
        }
        if (historyChanged && tab === 'chat' && result && !transfer) {
          const checked = await api('runs/' + result.id + '/');
          if (!valid()) return;
          if (checked.status !== result.status || checked.adopted !== result.adopted ||
              checked.assessment?.version !== result.assessment?.version) {
            result = checked;
            panel.querySelector('.xl-preview').outerHTML = output();
          }
        }
        activity = profile.activity;
      } catch (err) {
        if (!valid()) return;
        if (err.status === 401) return onSessionError(err);
        if (err.status === 403 || err.status === 404) {
          resetTask();
          if (err.status === 403) {
            nav.hidden = true;
            skills = catalog = archived = [];
            owner = false;
            side.replaceChildren();
            refreshRows();
          }
          if (active) panel.innerHTML = empty('当前内容不可用', '请重新核对账号、权限或记录状态。', button('refresh', '刷新'));
        } else if (active) toast('暂时无法同步小灵资料，请检查连接');
      } finally {
        checking = false;
      }
    }

    root.setInterval(checkForChanges, 15000);
    root.addEventListener('focus', checkForChanges);
    document.addEventListener('visibilitychange', checkForChanges);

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
