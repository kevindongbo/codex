// Adapted from kevindongbo/deekpseek-FSZY, task-stats/index.js.
const DEFAULT_BASE = 'https://open.feishu.cn/open-apis'
const CACHE_TTL = 60000
const MAX_RECORDS = 5000


class SourceError extends Error {
  constructor(message, code) {
    super(message)
    this.code = code || 'source'
  }
}

/* -------------------------------------------------------------- credentials */

function credentials() {
  const appId = process.env.FEISHU_APP_ID || ''
  const appSecret = process.env.FEISHU_APP_SECRET || ''
  const appToken = process.env.FEISHU_TASKSTATS_APP_TOKEN || process.env.BITABLE_APP_TOKEN || ''
  const tableId = process.env.FEISHU_TASKSTATS_TABLE_ID || ''
  if (!appId || !appSecret || !appToken || !tableId) {
    throw new SourceError('任务统计的应用或表格尚未配置', 'credentials')
  }
  return { appId, appSecret, appToken, tableId }
}

function apiBase() {
  return DEFAULT_BASE
}

async function tenantToken() {
  const { appId, appSecret } = await credentials()
  if (!appId || !appSecret) throw new SourceError('没有飞书应用凭证（FEISHU_APP_ID / FEISHU_APP_SECRET）', 'credentials')
  const response = await fetch(apiBase() + '/auth/v3/tenant_access_token/internal', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
    signal: AbortSignal.timeout(8000),
  })
  const body = await response.json().catch(() => null)
  if (!body || Number(body.code) !== 0 || !body.tenant_access_token) {
    throw Object.assign(new SourceError('获取飞书应用访问令牌失败', String((body && body.code) || 'auth')), { stage: '应用认证' })
  }
  return body.tenant_access_token
}

async function feishuGet(token, apiPath, query) {
  const params = Object.entries(query || {})
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([key, value]) => encodeURIComponent(key) + '=' + encodeURIComponent(String(value)))
    .join('&')
  const url = apiBase() + apiPath + (params ? '?' + params : '')
  const response = await fetch(url, {
    headers: { Authorization: 'Bearer ' + token },
    signal: AbortSignal.timeout(10000),
  })
  const body = await response.json().catch(() => null)
  if (!body) throw new SourceError('多维表格返回了非 JSON 响应（HTTP ' + response.status + '）', 'http')
  if (Number(body.code) !== 0) {
    const denied = [1254004, 1254030, 1770002].includes(Number(body.code))
    const error = new SourceError(body.msg || '读取多维表格失败', String(body.code))
    error.stage = '读取任务台账'
    error.denied = denied
    error.logId = body.error && body.error.log_id
    throw error
  }
  return body.data || {}
}

/* ---------------------------------------------------------------- reading */

function textOf(value) {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number') return String(value)
  if (Array.isArray(value)) return value.map(textOf).join('')
  if (typeof value === 'object') {
    if (typeof value.text === 'string') return value.text
    if (typeof value.name === 'string') return value.name
    return ''
  }
  return ''
}

function originalLink(value) {
  if (value && typeof value === 'object' && typeof value.link === 'string') return value.link
  return ''
}

function linkOf(value) {
  try {
    const link = new URL(originalLink(value))
    const host = link.hostname.toLowerCase()
    if (link.protocol === 'https:' && !link.username && !link.password &&
        ['feishu.cn', 'larksuite.com'].some(base => host === base || host.endsWith('.' + base))) return link.href
  } catch { /* No usable task link. */ }
  return ''
}

function peopleOf(value) {
  if (!Array.isArray(value)) return []
  return value
    .map((item) => ({
      id: (item && (item.id || item.open_id)) || '',
      name: (item && (item.name || item.en_name)) || (item && item.id) || '',
    }))
    .filter((person) => person.name)
}

function toMs(value) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : 0
}

function normalize(record) {
  const f = record.fields || {}
  const done = f['任务完成状态'] === true
  const due = toMs(f['截止时间'])
  const completed = toMs(f['完成时间'])
  const created = toMs(f['创建时间'])
  const kind = textOf(f['是否已逾期']).trim()
  // 不能直接用表里的「是否已逾期」公式：飞书把全天任务的截止存成 UTC 零点，
  // 公式再拿它跟完成时间比，会把"当天截止、当天完成"判成逾期（实测 7 条误判）。
  // 台账没有 is_all_day 字段，但全天任务的截止一定是整 UTC 零点 —— 用它识别，
  // 再按当地时间当天 23:59:59.999 作为截止时刻。
  const allDay = due > 0 && due % 86400000 === 0
  const deadline = deadlineOfMs(due, allDay)
  const lateDone = done && deadline > 0 && completed > 0 && completed > deadline
  const overdueTodo = !done && deadline > 0 && Date.now() > deadline
  return {
    id: String(f['任务 ID'] || record.record_id || ''),
    recordId: record.record_id,
    title: textOf(f['任务标题']) || '(无标题)',
    link: linkOf(f['任务标题']),
    description: textOf(f['任务描述']),
    done,
    due,
    deadline,
    completed,
    created,
    updated: toMs(f['更新时间']),
    lateDone,
    overdueTodo,
    overdue: lateDone || overdueTodo,
    onTime: done && !lateDone,
    noDue: !due,
    assignees: peopleOf(f['负责人']),
    creators: peopleOf(f['创建人']),
    // 飞书界面上的「公司任务 / 部门任务 / 单个成员任务」分组，台账里是自定义分组字段。
    group: textOf(f['自定义分组']).trim(),
    // 会签/或签：会签要全员勾完成才完成，或签任一人完成即完成。
    mode: textOf(f['任务完成方式']).trim(),
    // 「任务已完成人员」：真正勾过完成的人。会签下用它精确到人。
    finishers: peopleOf(f['任务已完成人员']),
    kind,
  }
}

/** 全天任务按当地日末算；带时刻的任务按原时间戳。 */
function deadlineOfMs(due, isAllDay) {
  const at = toMs(due)
  if (!at) return 0
  if (!isAllDay) return at
  const d = new Date(at)
  return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 23, 59, 59, 999).getTime()
}

let cache = { at: 0, atKey: '', tasks: [], appToken: '', tableId: '', tableName: '' }
let pending = null

async function loadTasks(force) {
  const { appToken, tableId } = await credentials()
  const key = appToken + '/' + tableId
  if (!force && cache.atKey === key && cache.tasks.length && Date.now() - cache.at < CACHE_TTL) return cache
  if (pending) return pending
  pending = (async () => {
    const token = await tenantToken()
    const tasks = []
    let pageToken = ''
    for (let guard = 0; guard < 20; guard += 1) {
      const data = await feishuGet(token, '/bitable/v1/apps/' + encodeURIComponent(appToken) + '/tables/' + encodeURIComponent(tableId) + '/records', {
        page_size: 500,
        page_token: pageToken || undefined,
      })
      for (const item of data.items || []) tasks.push(normalize(item))
      pageToken = data.page_token || ''
      if (!data.has_more) break
      if (!pageToken || tasks.length >= MAX_RECORDS || guard === 19) {
        throw new SourceError('任务台账读取不完整，请缩小源表范围后重试', 'incomplete')
      }
    }
    let tableName = ''
    try {
      const meta = await feishuGet(token, '/bitable/v1/apps/' + encodeURIComponent(appToken) + '/tables/' + encodeURIComponent(tableId), {})
      tableName = (meta.table && meta.table.name) || ''
    } catch {
      tableName = ''
    }
    cache = {
      at: Date.now(),
      atKey: key,
      tasks,
      appToken,
      tableId,
      tableName,
      lastSyncedAt: tasks.reduce((max, task) => Math.max(max, task.updated), 0),
    }
    pending = null
    return cache
  })().catch((error) => {
    pending = null
    throw error
  })
  return pending
}

/* ------------------------------------------------------------------- stats */

const DAY = 86400000

function monthKey(ms) {
  const d = new Date(ms)
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0')
}

function monthLabel(key) {
  const [year, month] = key.split('-')
  // 不带尾「月」：客户端用 locale 后缀拼接（zh「11月」/ en「11」），否则会变成「11月月」。
  return year + '年' + Number(month)
}

function emptyBucket() {
  return {
    total: 0,
    done: 0,
    todo: 0,
    onTime: 0,
    lateDone: 0,
    overdueTodo: 0,
    overdue: 0,
    noDue: 0,
    // 个人口径：本人完成、本人逾期完成（晚于截止但已勾）、本人未完成且逾期
    ownDone: 0,
    ownLate: 0,
    ownBlocked: 0,
    ownOnTime: 0,
    ownOverdue: 0,
  }
}

function addToBucket(bucket, task) {
  bucket.total += 1
  if (task.done) bucket.done += 1
  else bucket.todo += 1
  if (task.onTime) bucket.onTime += 1
  if (task.lateDone) bucket.lateDone += 1
  if (task.overdueTodo) bucket.overdueTodo += 1
  if (task.overdue) bucket.overdue += 1
  if (task.noDue) bucket.noDue += 1
}

function withRates(bucket) {
  const total = bucket.total || 0
  const dated = total - (bucket.noDue || 0)
  return {
    ...bucket,
    doneRate: total ? Math.round((bucket.done / total) * 1000) / 10 : 0,
    overdueRate: total ? Math.round((bucket.overdue / total) * 1000) / 10 : 0,
    // 无截止的任务天然不会逾期，按「有截止的任务」算一个更公允的逾期率
    overdueRateDated: dated > 0 ? Math.round((bucket.overdue / dated) * 1000) / 10 : 0,
    onTimeRate: total ? Math.round((bucket.onTime / total) * 1000) / 10 : 0,
    // 个人逾期只算「本人还没勾完成」的那部分：飞书不存每个人的完成时间，
    // 勾了完成就认定他交付了自己的那部分，任务整体拖期不连坐到他头上。
    // 逾期完成（ownLate）只作为任务级信息展示，不进个人逾期率。
    ownDoneRate: total ? Math.round(((bucket.ownDone || 0) / total) * 1000) / 10 : 0,
    ownLateRate: total ? Math.round(((bucket.ownLate || 0) / total) * 1000) / 10 : 0,
    ownOpenOverdueRate: total ? Math.round(((bucket.ownOverdue || 0) / total) * 1000) / 10 : 0,
    ownOverdueRate: total ? Math.round(((bucket.ownOverdue || 0) / total) * 1000) / 10 : 0,
    ownOverdueAll: (bucket.ownLate || 0) + (bucket.ownOverdue || 0),
  }
}

/** 该人在这条任务上是否已经算完成：勾过完成，或任务已完成（或签把全员记为完成）。 */
function selfDone(task, personId) {
  if (task.finishers.some((person) => (person.id || '') === personId)) return true
  return task.done
}

function dayStart(text) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(text || '').slice(0, 10))
  if (!match) return 0
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 0, 0, 0, 0).getTime()
}

function dayEnd(text) {
  const start = dayStart(text)
  return start ? start + DAY - 1 : 0
}

function inWindow(task, from, to) {
  if (!from && !to) return true
  const anchor = task.created || task.due || 0
  if (!anchor) return false
  if (from && anchor < from) return false
  if (to && anchor > to) return false
  return true
}

function buildOverview(tasks, { from, to, personId, group }) {
  const scoped = tasks.filter((task) => inWindow(task, from, to) && (!group || task.group === group))
  const people = new Map()
  const company = emptyBucket()
  for (const task of scoped) {
    addToBucket(company, task)
    const owners = task.assignees.length ? task.assignees : [{ id: '', name: '未指派' }]
    for (const owner of owners) {
      const key = owner.id || 'unassigned'
      const entry = people.get(key) || { id: key, name: owner.name || '未指派', ...emptyBucket() }
      entry.name = owner.name || entry.name
      addToBucket(entry, task)
      // 个人维度：本人勾过完成（或任务已完成）→ 完成；晚于截止 → 逾期完成；
      // 没勾且任务已逾期 → 未完成逾期。
      const mineDone = selfDone(task, key)
      if (mineDone) {
        entry.ownDone += 1
        if (task.lateDone) entry.ownLate += 1
        else if (task.overdue) entry.ownBlocked += 1
        else entry.ownOnTime += 1
      } else if (task.overdue) {
        entry.ownOverdue += 1
      }
      people.set(key, entry)
    }
  }
  const rows = [...people.values()]
    .map((row) => withRates(row))
    .sort((a, b) => b.total - a.total || b.overdueRate - a.overdueRate || a.name.localeCompare(b.name, 'zh-Hans-CN'))

  // 近 6 个月趋势（不受当前筛选窗口影响，按创建时间归月）
  const months = []
  const now = new Date()
  for (let i = 5; i >= 0; i -= 1) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1)
    months.push({ key: d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'), ...emptyBucket() })
  }
  const byKey = Object.fromEntries(months.map((month) => [month.key, month]))
  for (const task of tasks) {
    if (!task.created) continue
    const bucket = byKey[monthKey(task.created)]
    if (bucket) addToBucket(bucket, task)
  }
  const trend = months.map((month) => ({ month: month.key, label: monthLabel(month.key), ...withRates(month) }))

  const filteredPeople = personId ? rows.filter((row) => row.id === personId) : rows
  const selected = personId ? rows.filter((row) => row.id === personId)[0] || null : null
  const headline = selected ? selected : withRates(company)

  // 逾期任务里「谁还没完成」：负责人 − 任务已完成人员。这是唯一能精确到人的逾期口径。
  const missingTasks = []
  const missingByPerson = new Map()
  for (const task of scoped) {
    if (!task.overdue) continue
    const finished = new Set(task.finishers.map((person) => person.id || ''))
    const missing = task.assignees.filter((person) => !finished.has(person.id || ''))
    if (!missing.length) continue
    missingTasks.push({
      ...taskRow(task),
      missing: missing.map((person) => ({ id: person.id, name: person.name })),
      finishedCount: task.finishers.length,
      ownerCount: task.assignees.length,
    })
    for (const person of missing) {
      const key = person.id || 'unassigned'
      const row = missingByPerson.get(key) || { id: key, name: person.name || '未指派', count: 0 }
      row.count += 1
      missingByPerson.set(key, row)
    }
  }
  missingTasks.sort((a, b) => (a.due || 0) - (b.due || 0))

  // 近 7 天（按截止日归日）：每天到期多少、按时完成多少、逾期完成多少、还没完成多少
  const daily = []
  const endAt = to || Date.now()
  const endDate = new Date(endAt)
  const dayBuckets = new Map()
  for (let i = 6; i >= 0; i -= 1) {
    const d = new Date(endDate.getFullYear(), endDate.getMonth(), endDate.getDate() - i)
    const key = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
    const bucket = { date: key, label: pad(d.getMonth() + 1) + '-' + pad(d.getDate()), due: 0, onTime: 0, late: 0, open: 0, created: 0, completed: 0 }
    dayBuckets.set(key, bucket)
    daily.push(bucket)
  }
  // 选中具体人时，7 天图也只统计他参与的任务
  const dailyScope = personId
    ? scoped.filter((task) => task.assignees.some((person) => (person.id || '') === personId))
    : scoped
  for (const task of dailyScope) {
    if (task.deadline) {
      const bucket = dayBuckets.get(dayText(task.deadline))
      if (bucket) {
        bucket.due += 1
        if (task.lateDone) bucket.late += 1
        else if (task.onTime) bucket.onTime += 1
        else if (task.overdueTodo) bucket.open += 1
      }
    }
    if (task.created) {
      const createdBucket = dayBuckets.get(dayText(task.created))
      if (createdBucket) createdBucket.created += 1
    }
    if (task.completed) {
      const completedBucket = dayBuckets.get(dayText(task.completed))
      if (completedBucket) completedBucket.completed += 1
    }
  }
  for (const bucket of daily) {
    const settled = bucket.onTime + bucket.late + bucket.open
    bucket.settled = settled
    bucket.onTimeRate = settled ? Math.round((bucket.onTime / settled) * 1000) / 10 : 0
    bucket.overdueRate = settled ? Math.round(((bucket.late + bucket.open) / settled) * 1000) / 10 : 0
  }

  // 公司完成度按「自定义分组」拆：公司任务 / 部门任务 / 单个成员任务 / 未填
  const groupMap = new Map()
  for (const task of scoped) {
    const key = task.group || '(未填)'
    const bucket = groupMap.get(key) || { group: key, ...emptyBucket() }
    addToBucket(bucket, task)
    groupMap.set(key, bucket)
  }
  const groupsSummary = [...groupMap.values()]
    .map((bucket) => ({ ...withRates(bucket), group: bucket.group }))
    .sort((a, b) => b.total - a.total)

  return {
    window: { from: from ? dayText(from) : '', to: to ? dayText(to) : '' },
    company: withRates(company),
    headline,
    selected,
    // 返回全部人员，方便面板的人员下拉随时切换；表格是否收窄由面板决定。
    people: rows,
    selectedPersonId: personId || '',
    trend,
    totalTasks: scoped.length,
    scopedPeopleCount: filteredPeople.length,
    overdueMissing: {
      tasks: missingTasks,
      byPerson: [...missingByPerson.values()].sort((a, b) => b.count - a.count),
    },
    daily,
    groupsSummary,
  }
}

function pad(n) {
  return n < 10 ? '0' + n : String(n)
}

function dayText(ms) {
  const d = new Date(ms)
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')
}

function taskRow(task) {
  return {
    id: task.id,
    title: task.title,
    link: task.link,
    description: task.description,
    done: task.done,
    due: task.due,
    dueText: task.due ? dayText(task.due) : '',
    completed: task.completed,
    completedText: task.completed ? dayText(task.completed) : '',
    created: task.created,
    createdText: task.created ? dayText(task.created) : '',
    kind: task.kind,
    overdue: task.overdue,
    lateDone: task.lateDone,
    overdueTodo: task.overdueTodo,
    daysOverdue: task.overdueTodo && task.deadline ? Math.max(1, Math.ceil((Date.now() - task.deadline) / DAY)) : 0,
    assignees: task.assignees,
    mode: task.mode,
    finishers: task.finishers,
  }
}

/* ---------------------------------------------------------------- routing */

function json(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  })
  res.end(body)
}

async function handleOverview(req, res, url) {
  const from = dayStart(url.searchParams.get('from'))
  const to = dayEnd(url.searchParams.get('to'))
  const personId = url.searchParams.get('person') || ''
  const group = url.searchParams.get('group') || ''
  const force = url.searchParams.get('fresh') === '1'
  const source = await loadTasks(force)
  const overview = buildOverview(source.tasks, { from, to, personId, group })
  return json(res, 200, {
    ok: true,
    source: {
      tableName: source.tableName || '任务明细',
      recordCount: source.tasks.length,
      lastSyncedAt: source.lastSyncedAt || 0,
      readAt: source.at,
    },
    ...overview,
  })
}

const byDeadline = (a, b) => (a.deadline || Number.MAX_SAFE_INTEGER) - (b.deadline || Number.MAX_SAFE_INTEGER)
const byCompleted = (a, b) => (b.completed || 0) - (a.completed || 0)

async function handlePerson(req, res, url) {
  const id = url.searchParams.get('id') || ''
  const from = dayStart(url.searchParams.get('from'))
  const to = dayEnd(url.searchParams.get('to'))
  const source = await loadTasks(false)
  const group = url.searchParams.get('group') || ''
  const scoped = source.tasks.filter((task) => inWindow(task, from, to) && (!group || task.group === group))
  // overview 里「未指派」的伪 id 是 unassigned；它对应的是没有负责人的任务。
  const mine =
    id === 'unassigned'
      ? scoped.filter((task) => task.assignees.length === 0)
      : scoped.filter((task) => task.assignees.some((person) => (person.id || '') === id))
  // 四象限：任务逾期/未逾期 × 我已完成/我未完成。抽屉按这四组展示。
  const overdueDone = mine.filter((task) => task.overdue && selfDone(task, id)).sort(byDeadline)
  const overdueOpen = mine.filter((task) => task.overdue && !selfDone(task, id)).sort(byDeadline)
  const onTimeDone = mine.filter((task) => !task.overdue && selfDone(task, id)).sort(byCompleted)
  const onTimeOpen = mine.filter((task) => !task.overdue && !selfDone(task, id)).sort(byDeadline)
  const bucket = emptyBucket()
  for (const task of mine) {
    addToBucket(bucket, task)
    if (selfDone(task, id)) {
      bucket.ownDone += 1
      if (task.lateDone) bucket.ownLate += 1
      else if (task.overdue) bucket.ownBlocked += 1
      else bucket.ownOnTime += 1
    } else if (task.overdue) {
      bucket.ownOverdue += 1
    }
  }
  const owner = mine.flatMap((task) => task.assignees).find((person) => (person.id || '') === id)
  const person = { id, name: (owner && owner.name) || '未指派', ...withRates(bucket) }
  return json(res, 200, {
    ok: true,
    person,
    totals: {
      total: mine.length,
      ownDone: bucket.ownDone,
      ownLate: bucket.ownLate,
      myOverdue: overdueOpen.length,
      myOpen: onTimeOpen.length,
      taskOverdue: bucket.overdue,
      taskDone: bucket.done,
    },
    groups: {
      overdueDone: overdueDone.map(taskRow),
      overdueOpen: overdueOpen.map(taskRow),
      onTimeDone: onTimeDone.map(taskRow),
      onTimeOpen: onTimeOpen.map(taskRow),
    },
    // 兼容旧调用方
    overdue: overdueOpen.map(taskRow),
    overdueOthers: overdueDone.map(taskRow),
    open: onTimeOpen.map(taskRow),
    done: onTimeDone.map(taskRow),
  })
}

export async function taskStats(action, params, snapshot) {
  if (snapshot) cache = { ...snapshot, atKey: credentials().appToken + '/' + credentials().tableId }
  const url = new URL('https://open.feishu.cn/')
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) url.searchParams.set(key, String(value))
  }
  let body
  const capture = { writeHead() {}, end(result) { body = JSON.parse(result) } }
  if (action === 'task-overview') await handleOverview(null, capture, url)
  else await handlePerson(null, capture, url)
  const { at, tasks, tableName, lastSyncedAt } = cache
  return { body, snapshot: { at, tasks, tableName, lastSyncedAt } }
}
