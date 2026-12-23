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
    const tabs = {chat: '生成指令', knowledge: '知识库', history: '个人历史', skills: '智能体管理'};
    const access = {none: '未授权', use: '使用', edit: '维护草稿', publish: '发布与撤回', owner: '主账号'};
    let account = '', active = false, tab = '', epoch = 0, busy = false;
    let skills = [], owner = false, code = '', sku = '', input = '', result = null;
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
      result = edit = requestId = null;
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
        edit = result = null;
      }
      active = visible;
      if (entering) {
        resetList();
        tab = nextTab;
      }
      if (changed || entering) load();
    }

    function updateProfile(profile) {
      const old = skill();
      skills = profile.skills;
      owner = profile.can_manage;
      nav.hidden = !owner && !skills.length;
      if (!skill() || (!skill().enabled && tab !== 'skills')) {
        const next = skills.find(s => s.enabled) || skills[0];
        if (code !== next?.code) resetTask();
        code = next?.code || '';
      }
      if (old && (old.kb_revision !== skill()?.kb_revision || old.level !== skill()?.level)) {
        result = null;
        edit = null;
        requestId = null;
      }
      refreshRows();
    }

    function sidebar() {
      const icons = {chat: '✎', knowledge: '▤', history: '◷', skills: '⚙'};
      const links = Object.entries(tabs).filter(([key]) =>
        key === 'skills' ? owner : skill()?.enabled && (key !== 'knowledge' || editable()));
      side.innerHTML = `<div class="sidebar-heading"><span>小灵工作台</span><small>TikTok · 马来西亚</small></div>
        <nav class="sidebar-nav" aria-label="小灵功能"><div class="sidebar-group"><p>工作区</p>
        ${links.map(([key, label]) => `<button type="button" data-xl="go" data-value="${key}"
          class="side-link ${tab === key ? 'active' : ''}"><span class="side-icon" aria-hidden="true">${icons[key]}</span><span>${label}</span></button>`).join('')}
        </div></nav>`;
    }

    function heading() {
      const choices = skills.filter(s => s.enabled || tab === 'skills');
      const select = choices.map(s => option(s.code, s.name + (s.enabled ? '' : ' · 已停用'), code)).join('');
      return `<div class="xl-heading"><div><p class="eyebrow">小灵 AI 工作台 / TikTok MY</p>
        <h1>${tabs[tab]}</h1></div><div class="xl-actions">
        ${select ? `<select id="xlSkill" aria-label="切换智能体">${select}</select>` : ''}
        ${button('refresh', '刷新')}</div></div>`;
    }

    function failure(err) {
      if (err.status === 401) return onSessionError(err);
      if (err.status === 403 || err.status === 404) {
        resetTask();
        if (active) panel.innerHTML = empty('当前内容不可用', '请重新检查账号权限和资料状态。', button('refresh', '重新加载'));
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
        if ((tab === 'knowledge' && !editable()) || (tab === 'skills' && !owner)) return navigate('xiaoling', 'chat');
        sidebar();
        if (!skills.length || (!skill()?.enabled && tab !== 'skills')) {
          panel.innerHTML = heading() + `<section class="xl-card">${!skills.length ?
            empty('启用标题文案智能体', '主账号启用后可建立专属知识库、生成马来语标题指令，并为成员分配权限。',
              button('start', '启用标题文案', '', 'primary')) :
            empty('当前没有已启用的智能体', '进入管理中心启用一个智能体。', button('go', '智能体管理', 'skills'))}</section>`;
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
        } else if (tab === 'skills') {
          const grants = await api(endpoint('grants/'));
          if (!valid()) return;
          body = management(grants);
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

    function output() {
      if (!result) return `<section class="xl-card xl-preview"><h2>指令预览</h2>
        ${empty('等待生成', '系统将从当前智能体的已发布知识中查找依据。')}</section>`;
      const sources = result.citations.map((c, i) => `<li>${i + 1}. ${e(c.title)} · 修订 ${c.version}
        ${c.source ? ' / ' + e(c.source) : ''}</li>`).join('');
      return `<section class="xl-card xl-preview"><div class="xl-between"><h2>指令预览</h2>
        ${badge('知识库 v' + result.kb_revision)}</div>
        ${result.warnings.map(w => `<p class="xl-warning">${e(w)}</p>`).join('')}
        ${result.prompt ? `<pre tabindex="0">${e(result.prompt)}</pre>
          <div class="xl-actions">${button('copy', '复制指令', '', 'primary')}
          ${result.adopted ? badge('已采用') : button('adopt', '标记采用')}</div>` : ''}
        ${sources ? `<h3>本次引用</h3><ul>${sources}</ul>` : ''}</section>`;
    }

    function composer() {
      return `<div class="xl-grid"><form class="xl-card" id="xlCompose">
        <div class="xl-between"><h2>${e(skill().name)}</h2>${badge('指令模式')}</div>
        <label>商品与规格<select id="xlSku" name="sku">${productOptions(sku, '不关联商品，直接填写材料')}</select></label>
        <label>任务材料<textarea name="input" rows="7" maxlength="2000"
          placeholder="例如，帆布托特包有两个外袋。突出上班通勤时拿钥匙方便。">${e(input)}</textarea></label>
        <p>仅组装可复制的提问，不调用模型。复制到外部工具前，请核对引用内容。</p>
        <div class="xl-actions"><button class="button primary" type="submit">${result ? '重新生成' : '生成指令'}</button>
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
        const state = trash ? '回收站' : r.published ? '已发布' : r.live_version ? '新草稿 · 旧版生效中' : '草稿';
        const actions = trash ? (publisher() ? button('restore', '恢复为草稿', r.id) : '') :
          button('edit', '编辑', r.id) + (publisher() ? (
            (!r.published ? button('publish', '发布', r.id) : '') +
            (r.live_version ? button('disable', '撤回', r.id) : '') + button('delete', '删除', r.id, 'danger')) : '');
        return `<article class="xl-entry"><div class="xl-between"><h3>${e(r.title)}</h3>${badge(state)}</div>
          <p class="xl-body">${e(r.body)}</p><p>${e([r.tags, r.source, scope].filter(Boolean).join(' · '))}</p>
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
        <h3>${e(r.input || '所选商品的标题')}</h3>${r.adopted ? badge('已采用') : ''}</div>
        <p>${e(date(r.created_at))}</p><div class="xl-actions">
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
        if (form.id === 'xlCompose') {
          input = values.input.trim();
          sku = values.sku;
          const chosen = available().find(p => p.skuId === sku);
          if (sku && !chosen) throw new Error('请选择仍在使用的 SKU');
          if (!sku && !input) throw new Error('请填写任务材料或选择商品');
          requestId ||= root.crypto.randomUUID();
          const data = await api('runs/', 'POST', {
            request_id: requestId, skill: code, mode: 'prompt', task: skill().task, input,
            product_id: chosen?.apiProductId || null, sku_id: sku || null
          });
          return () => { result = data; requestId = null; panel.innerHTML = heading() + composer(); };
        }
        if (form.id === 'xlSearch') {
          return () => { query = values.query; page = 1; edit = null; load(); };
        }
        if (form.id === 'xlEditor') {
          const {scope, ...fields} = values;
          if (scope && !available().some(p => p.skuId === scope)) throw new Error('请核对适用的 SKU');
          const publish = submitter?.value === 'publish';
          await api(edit ? 'items/' + edit.id + '/' : endpoint('items/'), edit ? 'PATCH' : 'POST',
            {...fields, sku_id: scope || null, publish, ...(edit ? {version: edit.version} : {})});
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
          await api('skills/', 'POST', {code: 'copywriting'});
          return () => { code = 'copywriting'; load(); };
        }
        if (action === 'toggle') {
          const enabled = !skill().enabled;
          if (!enabled && !root.confirm('停用后将暂停该智能体的使用，保留资料与授权。确认停用？')) return;
          await api(endpoint(''), 'PATCH', {enabled, version: skill().version});
          return () => { resetTask(); load(); };
        }
        if (action === 'copy' || action === 'adopt') {
          const runPath = 'runs/' + result.id + '/';
          const checked = action === 'copy' ? await api(runPath) : await api(runPath + 'adopt/', 'POST', {});
          return () => {
            result = checked;
            if (action === 'copy' && checked.prompt) {
              if (navigator.clipboard) navigator.clipboard.writeText(checked.prompt)
                .then(() => toast('已复制指令'), () => toast('请在预览中手动复制'));
              else toast('请在预览中手动复制');
            }
            panel.innerHTML = heading() + composer();
          };
        }
        if (action === 'review') {
          const data = await api('runs/' + id + '/');
          return () => {
            sku = data.sku_id || ''; input = data.input; result = data; requestId = null;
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
          if (action === 'refresh') result = null;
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
      if (event.target.id === 'xlSkill') {
        resetTask();
        code = event.target.value;
        load();
      }
    });
    panel.addEventListener('input', event => {
      if (event.target.form?.id !== 'xlCompose') return;
      if (event.target.name === 'input') input = event.target.value;
      if (event.target.name === 'sku') sku = event.target.value;
      requestId = null;
      if (result) {
        result = null;
        panel.querySelector('.xl-preview').outerHTML = output();
        panel.querySelector('#xlCompose button[type=submit]').textContent = '生成指令';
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
