// Browser memory only. The same selected content is resubmitted against the server preview.
(function (root) {
  'use strict';

  const states = {new: '新增', changed: '变更', duplicate: '重复', deleted: '已删除', conflict: '冲突', invalid: '无效'};
  const statuses = {draft: '草稿', published: '已发布', protected: '已保护', withdrawn: '已撤回'};
  const fields = {title: '标题', body: '正文', tags: '标签', source: '来源', valid_until: '有效至'};
  const problem = '<p id="xlProblem" role="alert" hidden></p>';

  function reject(message) {
    throw Object.assign(new Error(message), {status: 400});
  }

  async function readFiles(input) {
    const files = Array.from(input.files);
    if (!files.length || files.length > 8) reject('每批请选择 1 至 8 个文件');
    if (files.some(f => f.size > 256 * 1024)) reject('单个文件不能超过 256 KB');
    if (files.reduce((n, f) => n + f.size, 0) > 512 * 1024) reject('这批文件超过 512 KB，请分批导入');
    return Promise.all(files.map(async file => {
      if (!/\.(txt|md|markdown|csv|json)$/i.test(file.name)) reject('仅支持 TXT、Markdown、CSV 和 JSON');
      try {
        const content = new TextDecoder('utf-8', {fatal: true}).decode(await file.arrayBuffer());
        return {name: file.name, content};
      } catch {
        reject(`无法读取「${file.name}」，请检查文件并保存为 UTF-8`);
      }
    }));
  }

  root.createXiaolingImports = function ({
    api, endpoint, skill, publisher, e, button, badge, date, empty, pager, productOptions,
    compareText, panel, toast, render, reload,
  }) {
    let pending = null, detail = null;
    const clear = () => { pending = detail = null; };
    const path = id => 'imports/' + encodeURIComponent(id) + '/';
    const origin = row => {
      const scope = row.status === 'invalid' ? '' : row.sku || (row.blocked === 'SKU 不可用' ? row.blocked : '通用');
      return e([row.filename, row.location, scope].filter(Boolean).join(' · '));
    };
    const metadata = row => {
      const data = row.after || row;
      const prefix = row.filename + ' · ' + row.location;
      const note = data.source.startsWith(prefix) ? data.source.slice(prefix.length).replace(/^ · /, '') : data.source;
      const text = [data.tags, note, data.valid_until && '有效至 ' + data.valid_until].filter(Boolean).join(' · ');
      return text ? `<p>${e(text)}</p>` : '';
    };
    const back = () => button('go', '返回知识库', 'knowledge');

    function home(list) {
      return `<div class="xl-grid xl-import"><form id="xlImport" class="xl-card">
        <div class="xl-between"><h2>导入到${e(skill().name)}</h2>${back()}</div>
        <p>先核对拆分和重复结果，确认后仅写入草稿。请先移除联系方式、私人对话和密钥。</p>
        <label>选择知识文件<input type="file" name="files" multiple required accept=".txt,.md,.markdown,.csv,.json"></label>
        <p id="xlFileNames" aria-live="polite"></p>
        <p>UTF-8 编码 · 最多 8 个文件、200 条知识。每个文件不超过 256 KB，合计不超过 512 KB。</p>
        <label>适用范围<select name="scope">${productOptions('', '按文件中的 SKU，未填写则通用')}</select></label>
        <details class="xl-formats"><summary>文件格式与拆分示例</summary>
          <p>TXT 按空行分段，Markdown 按标题和空行拆分。超长段落按 3,000 字拆分。CSV 每行一条，JSON 支持单个对象或对象数组。</p>
          <p>CSV 和 JSON 必填标题、正文。可选编号、标签、SKU、来源、有效至（年-月-日）。更新时沿用同一文件名和编号。</p>
          <pre>编号,标题,正文,标签
A01,肩带展示,展示肩带与包身的连接位置,拍摄</pre>
          <pre>[{"key":"A01","title":"肩带展示","body":"展示肩带与包身的连接位置"}]</pre>
        </details>
        ${problem}<button type="submit" class="button primary">拆分并预览</button>
      </form><section class="xl-card"><h2>导入批次</h2>
        ${list.results.map(b => `<article class="xl-entry">
          <div class="xl-between"><h3>${e(date(b.confirmed_at))} · ${b.total} 条</h3>${b.withdrawn_at ? badge('已撤回') : ''}</div>
          <p>${e(b.files.join('、'))}</p>${button('import-detail', '查看批次', b.id)}</article>`).join('') ||
          empty('还没有导入批次', '确认写入草稿后，可在这里查看条目和撤回影响。')}
        ${list.count ? pager(list) : ''}</section></div>`;
    }

    function diff(row) {
      const {before, after} = row;
      if (!after) return '';
      if (!before) return `<details><summary>查看内容</summary><p class="xl-body">${e(after.body)}</p>${metadata(row)}</details>`;
      return `<details ${row.status === 'changed' ? 'open' : ''}><summary>查看差异 · 上方为原内容，下方为导入内容</summary>
        ${Object.entries(fields).filter(([key]) => before[key] !== after[key]).map(([key, label]) =>
          `<h3>${label}</h3>${compareText(before[key] || '', after[key] || '')}`).join('') ||
          '<p>内容相同</p>'}</details>`;
    }

    function preview({rows, counts, expires_at}) {
      const filters = Object.keys(states).filter(key => counts[key]).map(key =>
        `<option value="${key}">${states[key]} · ${counts[key]}</option>`);
      return `<form class="xl-card xl-import" id="xlConfirmImport">
        <div class="xl-between"><h2>核对导入内容</h2>${badge(skill().name)}</div>
        <p>预览有效至 ${e(date(expires_at))}。默认勾选新增项，变更项须逐条确认。其余条目将跳过。</p>
        <div class="xl-actions">${Object.keys(states).filter(k => counts[k]).map(k => badge(states[k] + ' ' + counts[k])).join('')}</div>
        <div class="xl-between xl-import-controls">
          <select aria-label="按检测结果筛选" name="filter"><option value="">全部 ${rows.length} 条</option>${filters.join('')}</select>
          <div class="xl-actions">${button('import-cancel', '取消预览')}
          <button type="submit" class="button primary" aria-live="polite" ${counts.new ? '' : 'disabled'}>确认写入 ${counts.new} 条草稿</button></div>
        </div><p id="xlHiddenSelections" aria-live="polite" hidden></p>${problem}
        <div class="xl-import-rows">${rows.map(row => `<article class="xl-entry" data-result="${row.status}">
          <div class="xl-between"><div class="xl-actions">${badge(states[row.status])}<h3>${e(row.after?.title || row.filename)}</h3></div>
            ${['new', 'changed'].includes(row.status) ? `<label class="xl-check"><input type="checkbox" name="selected"
              value="${row.index}" ${row.status === 'new' ? 'checked' : ''}>写入草稿</label>` : ''}</div>
          <p>${origin(row)} · ${e(row.reason)}</p>${diff(row)}</article>`).join('')}</div>
      </form>`;
    }

    function report(data) {
      if (!data?.total) return '';
      const summary = `拆分 ${data.total} 条 · 新增 ${data.created} · 变更 ${data.updated} · 跳过 ${data.skipped.length}`;
      return `<div class="xl-import-report"><p>${summary}。确认时库内条目由 ${data.before} 条变为 ${data.after} 条（含草稿）。</p>
        ${data.skipped.length ? `<details><summary>查看跳过原因</summary>
          <ul>${data.skipped.map(row => `<li>文件 ${row.file} · ${e(row.location)} · ${e(row.reason)}</li>`).join('')}</ul>
        </details>` : ''}</div>`;
    }

    function showBatch(batch) {
      pending = null;
      detail = batch;
      const {counts, entries, confirmed_at, withdrawn_at, id} = batch;
      const canAct = publisher() && !withdrawn_at;
      const affected = counts.draft + counts.published;
      render(`<section class="xl-card xl-import" id="xlImportBatch">
        <div class="xl-between"><h2>批次详情 · ${e(date(confirmed_at))}</h2>
          <div class="xl-actions">${button('import-back', '返回批次列表')}${back()}</div></div>
        <p>${e(skill().name)} · 共 ${entries.length} 条${withdrawn_at ? ' · 已于 ' + e(date(withdrawn_at)) + ' 撤回' :
          canAct ? ' · 发布前请核对正文和适用范围，撤回时会跳过受保护的条目。' : ' · 请由有发布权限的成员审核。'}</p>
        ${report(batch.report)}
        <div class="xl-between"><div class="xl-actions">${Object.keys(statuses).filter(k => counts[k]).map(k =>
          badge(statuses[k] + ' ' + counts[k])).join('')}</div>
          <div class="xl-actions">${button('import-detail', '更新状态', id)}
            ${canAct && affected ? button('import-withdraw', '撤回批次', id, 'danger') : ''}
            ${canAct && counts.publishable ? button('import-publish', '发布 ' + counts.publishable + ' 条', id, 'primary') : ''}</div></div>
        ${problem}
        ${entries.map(row => `<article class="xl-entry"><div class="xl-between">
          <h3>${e(row.title)}</h3>${badge(statuses[row.status])}</div>
          <p>${origin(row)}${row.blocked && row.status === 'draft' ? ' · 无法发布（' + e(row.blocked) + '）' : ''}</p>
          ${row.body ? `<p class="xl-body">${e(row.body)}</p>${metadata(row)}` : ''}
          <p>${row.body ? '撤回时将' : ''}${e(row.effect)}</p></article>`).join('')}
      </section>`);
    }

    function change(input) {
      const form = input.form;
      if (form?.id === 'xlImport' && input.name === 'files') {
        panel.querySelector('#xlProblem').hidden = true;
        panel.querySelector('#xlFileNames').textContent = Array.from(input.files,
          f => f.name + ' (' + Math.ceil(f.size / 1024) + ' KB)').join('、');
      }
      if (form?.id !== 'xlConfirmImport') return;
      if (input.name === 'filter') {
        for (const el of form.querySelectorAll('[data-result]')) el.hidden = !!input.value && input.value !== el.dataset.result;
      }
      const count = form.querySelectorAll('[name=selected]:checked').length;
      const hidden = form.querySelectorAll('[data-result][hidden] [name=selected]:checked').length;
      const notice = form.querySelector('#xlHiddenSelections');
      notice.hidden = !hidden;
      notice.textContent = hidden ? `筛选隐藏了 ${hidden} 条已勾选内容，确认时仍会写入。选「全部」可重新核对。` : '';
      const submit = form.querySelector('[type=submit]');
      submit.textContent = '确认写入 ' + count + ' 条草稿';
      submit.disabled = !count;
    }

    async function submit(form, valid) {
      if (form.id === 'xlImport') {
        const sku_id = form.elements.scope.value || null;
        const files = await readFiles(form.elements.files);
        if (!valid()) return;
        const payload = {files, sku_id};
        const response = await api(endpoint('imports/'), 'POST', payload);
        return () => {
          pending = {id: response.id, payload};
          render(preview(response));
        };
      }
      if (form.id === 'xlConfirmImport' && pending) {
        const selected = new FormData(form).getAll('selected').map(Number);
        if (!selected.length) reject('请勾选需要写入的知识');
        const batch = await api(path(pending.id) + 'confirm/', 'POST', {...pending.payload, selected});
        return () => { showBatch(batch); toast('已写入草稿，尚未发布'); };
      }
    }

    async function act(action, id) {
      if (action === 'import-cancel' && pending) {
        await api(path(pending.id), 'DELETE', {});
        return reload;
      }
      if (action === 'import-back') return reload;
      if (action === 'import-detail') {
        const batch = await api(path(id));
        return () => showBatch(batch);
      }
      if (!publisher() || detail?.id !== id || detail.withdrawn_at) return;
      const {counts, confirmation} = detail;
      const publishing = action === 'import-publish';
      if (!publishing && action !== 'import-withdraw') return;
      const message = publishing ?
        `确认发布 ${counts.publishable} 条草稿？发布后，团队可在生成内容时引用这些知识。其余条目保持原状。` :
        `确认撤回 ${counts.draft + counts.published} 条知识？新增项移入回收站，变更项恢复原稿与原发布状态。跳过 ${counts.protected} 条受保护的知识。`;
      if (!root.confirm(message)) return;
      const next = await api(path(id) + (publishing ? 'publish/' : 'withdraw/'), 'POST', {confirmation});
      return () => { showBatch(next); toast(publishing ? '已发布所列草稿' : '批次已撤回'); };
    }

    return {clear, home, change, submit, act};
  };
})(globalThis);
