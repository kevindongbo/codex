// Combine historical Bitable records with the work tasklists readable by the ERP app.
import { setTimeout as wait } from 'node:timers/promises'
import { beijingDay, beijingDayStart, calendarDays, DAY_MS } from './report_dates.mjs'

const API = 'https://open.feishu.cn/open-apis'
const SOURCE_TTL = 60_000
const DETAIL_TTL = 5 * 60_000
const MAX_RECORDS = 5000
const MAX_DETAILS_PER_READ = 12
const TASKLISTS = '/task/v2/tasklists'
const FALLBACK_AGE = 15 * 60_000
const LEDGER_REQUEST_TIMEOUT = 5500
const LEDGER_READ_TIMEOUT = 12_000
const GUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

const statusKeys = [
  'onTime', 'lateDone', 'overdueOpen', 'open', 'completed',
]

class SourceError extends Error {
  constructor(message, code, stage) {
    super(message)
    this.code = code
    this.stage = stage
    this.denied = [10003, 1254004, 1254030, 1470403, 1470404, 1770002, 99991672, 99991679].includes(Number(code))
  }
}

function accessDenied(error) {
  return error.denied || [401, 403, 404].includes(error.httpStatus)
}

function rateLimited(error) {
  return error.httpStatus === 429 || [99991668, 99991400].includes(Number(error.code))
}

function timedOut(error) {
  return error.code === 'timeout' || [408, 504].includes(error.httpStatus) || Number(error.code) === 1255040
}

function temporaryError(error) {
  return error.code === 'network' || timedOut(error) ||
    error.httpStatus >= 500 || Number(error.code) === 1470500
}

async function readFeishu(path, query, options, expires, stage, { retry = true, requestTimeout = 2750 } = {}) {
  const url = new URL(API + path)
  url.search = new URLSearchParams(query)
  async function attempt() {
    const remaining = expires - Date.now()
    if (remaining <= 0) throw new SourceError('读取飞书超时', 'timeout', stage)
    const signal = AbortSignal.timeout(Math.min(requestTimeout, remaining))
    let response
    let body
    try {
      response = await fetch(url, { ...options, redirect: 'error', signal })
      body = await response.json()
    } catch {
      if (!response || signal.aborted) {
        throw new SourceError('飞书连接失败或超时', signal.aborted ? 'timeout' : 'network', stage)
      }
    }
    if (!response.ok || body?.code !== 0) {
      const code = Number.isInteger(body?.code) && body.code !== 0 ? String(body.code) : 'http'
      throw Object.assign(new SourceError('读取飞书失败', code, stage), { httpStatus: response.status })
    }
    return body
  }
  try {
    return await attempt()
  } catch (error) {
    if (!retry || accessDenied(error) || rateLimited(error) || !temporaryError(error) || expires - Date.now() < 500) {
      throw error
    }
    await wait(150)
    return attempt()
  }
}

async function get(token, path, query, expires, stage, limits) {
  const body = await readFeishu(path, query, { headers: { Authorization: 'Bearer ' + token } }, expires, stage, limits)
  if (!body.data || typeof body.data !== 'object' || Array.isArray(body.data)) {
    throw new SourceError('飞书返回了无效响应', 'incomplete', stage)
  }
  return body.data
}

async function taskToken(appId, secret, expires) {
  const body = await readFeishu('/auth/v3/tenant_access_token/internal', {}, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ app_id: appId, app_secret: secret }),
  }, expires, '飞书应用鉴权')
  if (typeof body.tenant_access_token !== 'string' || !body.tenant_access_token) {
    throw new SourceError('飞书未返回有效应用凭证', 'incomplete', '飞书应用鉴权')
  }
  return body.tenant_access_token
}

function failureOf(error) {
  const code = /^\d{3,12}$/.test(error.code) ? error.code : ''
  const reason = [99991672, 99991679].includes(Number(code)) ? 'scope' :
    accessDenied(error) ? 'access' : rateLimited(error) ? 'rate' :
      timedOut(error) ? 'timeout' : temporaryError(error) ? 'connection' : 'response'
  return { reason, code }
}

function textOf(value) {
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  if (Array.isArray(value)) return value.map(textOf).join('')
  const label = value?.text ?? value?.name
  return typeof label === 'string' ? label : ''
}

function taskLink(value) {
  const links = Array.isArray(value) ? value : [value]
  for (const item of links) {
    const url = typeof item === 'string' ? item : item?.link
    if (!url) continue
    try {
      const link = new URL(url)
      const host = link.hostname.toLowerCase()
      if (link.protocol === 'https:' && !link.username && !link.password &&
          ['feishu.cn', 'larksuite.com', 'larkoffice.com'].some(base => host === base || host.endsWith('.' + base))) return link.href
    } catch { /* Skip malformed source links. */ }
  }
  return ''
}

function toMs(value) {
  const number = Number(value)
  return Number.isSafeInteger(number) && number > 0 && number < 253402214400000 ? number : 0
}

function peopleOf(value) {
  const people = new Map()
  for (const item of Array.isArray(value) ? value : []) {
    const id = String(item?.id || item?.open_id || '').trim()
    if (!id || people.has(id)) continue
    people.set(id, { id, name: item.name || item.en_name || id, completedAt: toMs(item.completed_at) })
  }
  return [...people.values()]
}

function completionRecords(value, assignees) {
  const allowed = new Set(assignees.map(person => person.id))
  const times = Object.create(null)
  const conflicts = new Set()
  for (const entry of Array.isArray(value) ? value : []) {
    const id = entry?.id || entry?.open_id
    if (!allowed.has(id)) continue
    const time = toMs(entry.completed_at)
    if (!time && entry.completed_at !== 0 && entry.completed_at !== '0') continue
    if (Object.hasOwn(times, id) && times[id] !== time) conflicts.add(id)
    times[id] = time
  }
  for (const id of conflicts) delete times[id]
  return times
}

function ledgerCompletionRecords(value, assignees) {
  const json = textOf(value).trim()
  if (!json || json.length > 40_000) return {}
  try {
    return completionRecords(JSON.parse(json), assignees)
  } catch {
    return {}
  }
}

export function normalizeTask(record, observedAt) {
  const fields = record.fields || {}
  const sourceId = textOf(fields['任务 ID']).trim()
  const link = taskLink(fields['任务链接']) || taskLink(fields['任务标题'])
  const linkParams = link ? new URL(link).searchParams : null
  const guid = [textOf(fields['任务 GUID']).trim(), sourceId, linkParams?.get('guid'), linkParams?.get('task_guid')]
    .find(value => value && GUID.test(value)) || ''
  const due = toMs(fields['截止时间'])
  const allDay = typeof fields['是否全天'] === 'boolean'
    ? fields['是否全天']
    : due > 0 && due % DAY_MS === 0
  const observed = toMs(observedAt)
  const assignees = peopleOf(fields['负责人'])
  return {
    id: sourceId || guid || record.record_id,
    guid,
    title: textOf(fields['任务标题']) || '未命名任务',
    link,
    mode: textOf(fields['任务完成方式']).trim(),
    group: textOf(fields['自定义分组']).trim(),
    due,
    allDay,
    explicitAllDay: typeof fields['是否全天'] === 'boolean',
    completedAt: toMs(fields['完成时间']),
    createdAt: toMs(fields['创建时间']),
    updatedAt: toMs(fields['更新时间']),
    observedAt: observed,
    done: fields['任务完成状态'] === true,
    assignees,
    finishers: peopleOf(fields['任务已完成人员']),
    finishersReported: Array.isArray(fields['任务已完成人员']),
    ledgerTimes: ledgerCompletionRecords(fields['个人完成记录'], assignees),
  }
}

function sameLedgerEntry(current, previous) {
  return current.guid === previous.guid && current.due === previous.due &&
    current.updatedAt === previous.updatedAt && current.done === previous.done &&
    current.completedAt === previous.completedAt && current.mode === previous.mode &&
    current.allDay === previous.allDay && current.explicitAllDay === previous.explicitAllDay &&
    JSON.stringify(current.ledgerTimes) === JSON.stringify(previous.ledgerTimes) &&
    current.assignees.map(person => person.id).join(',') === previous.assignees.map(person => person.id).join(',') &&
    current.finishers.map(person => `${person.id}:${person.completedAt}`).join(',') ===
      previous.finishers.map(person => `${person.id}:${person.completedAt}`).join(',')
}

async function readLedger(token, path, expires, previous) {
  let pageToken = ''
  let count = 0
  const tasks = new Map()
  const seenPages = new Set()
  const previousTasks = new Map((previous?.tasks || []).map(task => [task.id, task]))
  for (;;) {
    const data = await get(token, path + '/records', {
      page_size: 500, user_id_type: 'open_id', ...(pageToken ? { page_token: pageToken } : {}),
    }, expires, '读取任务台账', { requestTimeout: LEDGER_REQUEST_TIMEOUT })
    if (data.items != null && !Array.isArray(data.items)) throw new SourceError('飞书未返回有效的任务记录', 'incomplete')
    const records = data.items || []
    const observedAt = Date.now()
    count += records.length
    if (count > MAX_RECORDS) throw new SourceError('任务台账超出单次读取上限，请管理员归档历史记录', 'incomplete')
    for (const record of records) {
      const task = normalizeTask(record, observedAt)
      if (!task.id) continue
      const duplicate = tasks.get(task.id)
      if (duplicate && duplicate.updatedAt >= task.updatedAt) continue
      const old = previousTasks.get(task.id)
      if (old && sameLedgerEntry(task, old)) {
        task.detail = old.detail
        task.observedAt = old.observedAt || task.observedAt
      }
      tasks.set(task.id, task)
    }
    if (!data.has_more) break
    pageToken = data.page_token
    if (!pageToken || seenPages.has(pageToken)) throw new SourceError('飞书任务台账分页不完整，请刷新重试', 'incomplete')
    seenPages.add(pageToken)
  }
  return { at: Date.now(), tasks: [...tasks.values()], state: 'ready' }
}

function taskKey(task) {
  return task.guid ? task.guid.toLowerCase() : task.id
}

function assigneeMembers(members) {
  return (Array.isArray(members) ? members : []).filter(member => member?.role === 'assignee' && member.type !== 'app')
}

function taskFromList(item, group, observedAt) {
  const guid = typeof item.guid === 'string' && GUID.test(item.guid) ? item.guid.toLowerCase() : ''
  if (!guid) throw new SourceError('原生清单返回了无效的任务标识', 'incomplete')
  const assignees = peopleOf(assigneeMembers(item.members))
  const completedAt = toMs(item.completed_at)
  return {
    native: true, id: guid, guid, group, observedAt, title: textOf(item.summary).trim() || '未命名任务',
    link: 'https://applink.feishu.cn/client/todo/detail?guid=' + guid + '&mode=app',
    due: toMs(item.due?.timestamp), allDay: item.due?.is_all_day === true,
    explicitAllDay: typeof item.due?.is_all_day === 'boolean',
    mode: [1, 2].includes(Number(item.mode)) ? String(item.mode) : '',
    createdAt: toMs(item.created_at), updatedAt: toMs(item.updated_at), completedAt, done: Boolean(completedAt),
    assignees, finishers: [], ledgerTimes: completionRecords(item.assignee_related, assignees),
  }
}

async function nativePages(token, path, expires, maxItems) {
  const items = []
  const pages = new Set()
  let page = ''
  for (;;) {
    const data = await get(token, path, {
      page_size: 100, user_id_type: 'open_id', ...(page ? { page_token: page } : {}),
    }, expires, '读取原生任务清单')
    if (data.items != null && !Array.isArray(data.items)) throw new SourceError('原生清单数据格式无效', 'incomplete')
    items.push(...(data.items || []))
    if (items.length > maxItems) throw new SourceError('原生清单超过单次同步容量', 'incomplete')
    if (!data.has_more) return items
    page = data.page_token
    if (typeof page !== 'string' || !page || pages.has(page) || pages.size >= 100) {
      throw new SourceError('原生清单分页不完整', 'incomplete')
    }
    pages.add(page)
  }
}

function recentLists(previous) {
  return (previous?.lists || [])
    .filter(list => Date.now() - list.at <= FALLBACK_AGE)
    .map(list => ({ ...list, stale: true }))
}

function failedLedger(error, previous) {
  const failure = failureOf(error)
  if (accessDenied(error)) return { at: 0, tasks: [], state: 'restricted', ...failure }
  if (previous?.at && Date.now() - previous.at <= FALLBACK_AGE) {
    return { at: previous.at, tasks: previous.tasks, state: 'cached', ...failure }
  }
  return { at: 0, tasks: [], state: 'unavailable', ...failure }
}

function failedNative(error, previous) {
  const blocked = accessDenied(error)
  return { lists: blocked ? [] : recentLists(previous), state: blocked ? 'restricted' : 'unavailable',
    listCount: previous?.listCount || 0, ...failureOf(error) }
}

async function readNativeTasklists(token, expires, previous) {
  const old = new Map(recentLists(previous).map(list => [list.guid, list]))
  let discovered
  try {
    const lists = await nativePages(token, TASKLISTS, expires, 100)
    if (lists.some(list => typeof list.guid !== 'string' || !GUID.test(list.guid))) {
      throw new SourceError('飞书清单标识无效', 'incomplete')
    }
    discovered = [...new Map(lists.map(list => [list.guid.toLowerCase(), list])).values()]
  } catch (error) {
    return failedNative(error, previous)
  }
  if (!discovered.length) return { lists: [], state: 'empty', listCount: 0 }
  const lists = []
  let failures = 0
  let restricted = 0
  let firstFailure
  for (let offset = 0; offset < discovered.length; offset += 4) {
    const results = await Promise.allSettled(discovered.slice(offset, offset + 4).map(async list => {
      const guid = list.guid.toLowerCase()
      const items = await nativePages(token, TASKLISTS + '/' + guid + '/tasks', expires, MAX_RECORDS)
      const at = Date.now()
      return { guid, at, tasks: items.map(item => taskFromList(item, textOf(list.name).trim(), at)) }
    }))
    for (const [index, result] of results.entries()) {
      if (result.status === 'fulfilled') {
        lists.push(result.value)
        continue
      }
      failures++
      const error = result.reason
      firstFailure ||= error
      if (accessDenied(error)) restricted++
      else {
        const cached = old.get(discovered[offset + index].guid.toLowerCase())
        if (cached) lists.push(cached)
      }
    }
  }
  const state = !failures ? 'ready' : restricted === discovered.length ? 'restricted' : lists.length ? 'partial' : 'unavailable'
  return { lists, state, listCount: discovered.length, failures, restricted,
    ...(firstFailure ? failureOf(firstFailure) : {}) }
}

function mergeTaskSources(ledger, native, previous) {
  const merged = new Map()
  const old = new Map((previous?.tasks || []).map(task => [taskKey(task), task]))
  for (const task of ledger.tasks) {
    const key = taskKey(task)
    if (!merged.has(key) || merged.get(key).updatedAt < task.updatedAt) {
      const prior = old.get(key)
      const hasMatchingDetail = prior && !prior.native && sameLedgerEntry(task, prior)
      merged.set(key, { ...task, staleAt: ledger.state === 'cached' ? ledger.at : 0,
        detail: hasMatchingDetail ? prior.detail : task.detail })
    }
  }
  const seen = new Set()
  // Use a current copy before a cached copy of a task shared into more than one list.
  const lists = [...native.lists].sort((a, b) => Number(Boolean(a.stale)) - Number(Boolean(b.stale)) || b.at - a.at)
  for (const list of lists) {
    for (const item of list.tasks) {
      if (seen.has(item.guid)) continue
      seen.add(item.guid)
      const saved = merged.get(item.guid)
      if (saved && !saved.staleAt && (list.stale || (item.updatedAt && item.updatedAt < saved.updatedAt))) continue
      if (saved?.staleAt && list.stale && list.at <= saved.staleAt) continue
      const names = new Map((saved?.assignees || []).map(person => [person.id, person.name]))
      const assignees = item.assignees.map(person => ({ ...person,
        name: person.name !== person.id ? person.name : names.get(person.id) || person.name }))
      const ids = new Set(assignees.map(person => person.id))
      const sameCompletion = saved && item.done === saved.done &&
        Math.floor(item.completedAt / 1000) === Math.floor(saved.completedAt / 1000)
      const task = {
        ...item, assignees, id: saved?.id || item.id, group: saved?.group || item.group,
        staleAt: list.stale ? list.at : 0,
        createdAt: item.createdAt || saved?.createdAt || 0, mode: item.mode || saved?.mode || '',
        finishers: sameCompletion ? saved.finishers.filter(person => ids.has(person.id)) : [],
        finishersReported: Boolean(sameCompletion && saved.finishersReported &&
          assignees.length === saved.assignees.length && saved.assignees.every(person => ids.has(person.id))),
        ledgerTimes: {
          ...Object.fromEntries(Object.entries(sameCompletion ? saved.ledgerTimes : {}).filter(([id]) => ids.has(id))),
          ...item.ledgerTimes,
        },
      }
      const prior = old.get(item.guid) || saved
      if (prior && sameLedgerEntry(task, prior)) {
        task.observedAt = prior.observedAt || task.observedAt
        const detail = prior.detail
        if (detail?.result !== 'read' || (detail.done ?? task.done) === task.done &&
            (detail.completedAt ?? task.completedAt) === task.completedAt && (detail.due ?? task.due) === task.due) {
          task.detail = detail
        }
      }
      merged.set(item.guid, task)
    }
  }
  return [...merged.values()]
}

function datePrecision(task) {
  return typeof task.detail?.allDay === 'boolean' ? task.detail.allDay : task.allDay
}

function deadline(task) {
  const due = task.detail?.due ?? task.due
  if (!due || !datePrecision(task)) return due
  return beijingDayStart(beijingDay(due)) + DAY_MS - 1
}

function scopeAnchor(task) {
  return deadline(task) || task.detail?.createdAt || task.createdAt
}

function parseScope(params) {
  const from = params.from ? beijingDayStart(params.from) : 0
  const to = params.to ? beijingDayStart(params.to) + DAY_MS - 1 : 0
  return { from, to, group: params.group || '' }
}

function scopedTasks(tasks, scope) {
  return tasks.filter(task => {
    const anchor = scopeAnchor(task)
    return (!scope.group || task.group === scope.group) &&
      (!scope.from || anchor >= scope.from) && (!scope.to || (anchor > 0 && anchor <= scope.to))
  })
}

function isAny(task) {
  return task.detail?.mode ? task.detail.mode === 2 : task.mode === '2' || task.mode.startsWith('或签')
}

function modeLabel(task) {
  if (task.assignees.length === 1) return '单人'
  if (task.native && !task.detail?.mode && !task.mode) return '多人'
  return isAny(task) ? '或签' : '会签'
}

function taskDone(task) {
  return task.detail?.done ?? task.done
}

function knownMemberTime(task, id) {
  const native = task.detail?.memberTimes?.[id]
  return native ?? task.ledgerTimes?.[id] ?? (task.finishers.find(person => person.id === id)?.completedAt || undefined)
}

function needsDetails(task) {
  if (!task.guid || task.staleAt) return false
  const detail = task.detail
  if (task.native && !scopeAnchor(task) && detail?.result !== 'read') return true
  // A midnight-UTC timestamp may be an all-day date or a specific 08:00 deadline.
  if (task.due && !task.explicitAllDay && detail?.allDay == null && task.due % DAY_MS === 0) return true
  const done = taskDone(task)
  if (done && !(detail?.completedAt || task.completedAt)) return true
  if (task.native && task.assignees.length > 1 && !detail?.mode && !task.mode) return true
  if (task.assignees.length < 2 || isAny(task)) return false
  return task.assignees.some(person => {
    const time = knownMemberTime(task, person.id)
    return time == null || (!done && time === 0)
  })
}

function shouldFetchDetail(task, now) {
  const ttl = taskDone(task) || task.detail?.result === 'restricted' ? DETAIL_TTL : SOURCE_TTL
  return needsDetails(task) && now - (task.detail?.checkedAt || 0) >= ttl
}

function nativeTaskDetail(task, native, checkedAt) {
  if (!native || (native.guid && native.guid.toLowerCase() !== task.guid.toLowerCase())) {
    return { checkedAt, result: 'sourceDisagrees' }
  }
  const completedAt = toMs(native.completed_at)
  const knownCompletion = completedAt > 0 || native.completed_at === 0 || native.completed_at === '0'
  const due = toMs(native.due?.timestamp)
  const updatedAt = toMs(native.updated_at)
  const sameDue = due === task.due || (due && task.due && native.due?.is_all_day && beijingDay(due) === beijingDay(task.due))
  const sameCompletion = !knownCompletion || (Boolean(completedAt) === task.done &&
    (!task.completedAt || Math.floor(completedAt / 1000) === Math.floor(task.completedAt / 1000)))
  const roster = new Set(assigneeMembers(native.members).map(member => member.id))
  const sameRoster = !Array.isArray(native.members) ||
    (roster.size === task.assignees.length && task.assignees.every(person => roster.has(person.id)))
  const current = sameRoster && ((sameDue && sameCompletion) || (updatedAt && updatedAt >= task.updatedAt))
  const memberTimes = completionRecords(native.assignee_related, task.assignees)
  if (!current) {
    // A mirrored deadline can differ even when both sources describe the same completion.
    // Accept the actual clicks in that case and keep the selected deadline for scoring.
    if (sameRoster && Array.isArray(native.members) && task.assignees.length > 1 && !isAny(task) &&
        Number(native.mode) === 1 && task.done && task.completedAt && sameCompletion && completedAt) {
      const verifiedTimes = Object.fromEntries(Object.entries(memberTimes).filter(([, time]) => time > 0 && time <= completedAt))
      if (Object.keys(verifiedTimes).length) return { checkedAt, result: 'read', memberTimes: verifiedTimes }
    }
    return { checkedAt, result: 'sourceDisagrees' }
  }
  return {
    checkedAt,
    result: 'read',
    due,
    allDay: typeof native.due?.is_all_day === 'boolean' ? native.due.is_all_day : undefined,
    mode: [1, 2].includes(Number(native.mode)) ? Number(native.mode) : undefined,
    createdAt: toMs(native.created_at),
    completedAt: knownCompletion ? completedAt : undefined,
    done: knownCompletion ? Boolean(completedAt) : undefined,
    memberTimes,
  }
}

async function enrichTasks(tasks, token, expires) {
  const now = Date.now()
  const queue = tasks.filter(task => shouldFetchDetail(task, now))
    .map(task => ({ task, priority: ['onTime', 'open'].includes(teamOutcome(task, now).status) ? 1 : 0 }))
    .sort((a, b) => (a.task.detail?.checkedAt || 0) - (b.task.detail?.checkedAt || 0) ||
      a.priority - b.priority || scopeAnchor(b.task) - scopeAnchor(a.task))
    .slice(0, MAX_DETAILS_PER_READ)
    .map(item => item.task)
  let index = 0
  let nextRequest = now
  let pause = 0
  const detailEnd = Math.min(expires, now + 4000)
  async function worker() {
    while (!pause && index < queue.length && Date.now() < detailEnd - 300) {
      const task = queue[index++]
      const start = Math.max(nextRequest, Date.now())
      if (start >= detailEnd - 300) return
      nextRequest = start + 160
      if (start > Date.now()) await wait(start - Date.now())
      if (pause) return
      const checkedAt = Date.now()
      try {
        const data = await get(token, '/task/v2/tasks/' + encodeURIComponent(task.guid), {
          user_id_type: 'open_id',
        }, detailEnd, '读取成员完成时间', { retry: false })
        const detail = nativeTaskDetail(task, data.task, checkedAt)
        if (detail.result === 'read' || task.detail?.result !== 'read') task.detail = detail
        else task.detail.checkedAt = checkedAt
      } catch (error) {
        const code = Number(error.code)
        if (rateLimited(error)) pause = Math.max(pause, 60_000)
        if ([99991672, 99991679].includes(code)) pause = DETAIL_TTL
        const failure = failureOf(error)
        if (accessDenied(error)) task.detail = { checkedAt, result: 'restricted', ...failure }
        else if (task.detail?.result === 'read') task.detail.checkedAt = checkedAt
        else task.detail = { checkedAt, result: 'unavailable', ...failure }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker))
  return pause ? Date.now() + pause : 0
}

function outcome(status, done, completedAt = 0, evidence = '') {
  return { status, done, completedAt, evidence }
}

function completedOutcome(task, completedAt, evidence) {
  const due = deadline(task)
  if (!due || !completedAt) return outcome('completed', true, completedAt, evidence)
  return outcome(completedAt <= due ? 'onTime' : 'lateDone', true, completedAt, evidence)
}

export function teamOutcome(task, now) {
  if (taskDone(task)) return completedOutcome(task, task.detail?.completedAt ?? task.completedAt, 'task')
  const due = deadline(task)
  const observed = Math.min(now, task.staleAt || now)
  return outcome(due && observed > due ? 'overdueOpen' : 'open', false)
}

export function memberOutcome(task, personId, now) {
  const due = deadline(task)
  const observed = Math.min(now, task.staleAt || now)
  const pending = outcome(due && observed > due ? 'overdueOpen' : 'open', false)
  const done = taskDone(task)
  const finishedAt = task.detail?.completedAt ?? task.completedAt
  if (task.assignees.length > 1 && isAny(task)) return done ? completedOutcome(task, finishedAt, 'shared') : pending
  const recorded = knownMemberTime(task, personId)
  if (task.assignees.length === 1) {
    return done || recorded ? completedOutcome(task, recorded || finishedAt, 'member') : pending
  }
  if (recorded === 0) return pending
  if (recorded) return completedOutcome(task, recorded, 'member')
  const credited = task.finishers.find(person => person.id === personId)
  if (credited || done) {
    const wasCompleteAtRead = Boolean(credited || task.done) && task.observedAt > 0 && task.observedAt <= due
    if (due && ((done && finishedAt && finishedAt <= due) || wasCompleteAtRead)) {
      return outcome('onTime', true, 0, 'confirmedBeforeDeadline')
    }
    return outcome('completed', true, 0, 'ledger')
  }
  return pending
}

function bucket() {
  return { total: 0, done: 0, missingTime: 0, ...Object.fromEntries(statusKeys.map(key => [key, 0])) }
}

function count(result, item) {
  result.total++
  if (item.done) result.done++
  if (item.done && !item.completedAt) result.missingTime++
  result[item.status]++
}

function summarize(data) {
  const overdue = data.lateDone + data.overdueOpen
  const assessable = data.onTime + overdue
  const ratio = count => assessable ? Math.round(1000 * count / assessable) / 10 : null
  return {
    ...data, overdue, assessable, incomplete: data.open + data.overdueOpen,
    doneRate: data.total ? Math.round(1000 * data.done / data.total) / 10 : null,
    onTimeRate: ratio(data.onTime),
    overdueRate: ratio(overdue),
  }
}

function taskSigning(task) {
  const done = taskDone(task)
  const single = task.assignees.length === 1
  const any = isAny(task)
  const all = task.detail?.mode ? task.detail.mode === 1 : task.mode === '1' || task.mode.startsWith('会签')
  const nativeCompletedAt = task.detail?.completedAt
  const sameCompletion = done === task.done &&
    (!nativeCompletedAt || !task.completedAt || Math.floor(nativeCompletedAt / 1000) === Math.floor(task.completedAt / 1000))
  const signerIds = new Set(sameCompletion ? task.finishers.map(person => person.id) : [])
  const counts = { signed: 0, unsigned: 0, unknown: 0 }
  const members = task.assignees.map(person => {
    let at = task.detail?.memberTimes?.[person.id] ?? (sameCompletion ? knownMemberTime(task, person.id) : undefined)
    let state = 'unknown'
    if (at === 0) state = 'unsigned'
    else if (at || signerIds.has(person.id) || (done && (single || all))) {
      state = 'signed'
      if (single && !at) at = nativeCompletedAt ?? task.completedAt
    } else if (!done && (single || any || (sameCompletion && task.finishersReported))) state = 'unsigned'
    counts[state]++
    return { id: person.id, name: person.name === person.id ? '' : person.name, state, completedAt: at || 0 }
  })
  return { total: members.length, ...counts, members, anyDone: any && !single && done }
}

function taskRow(task, item, now) {
  const due = deadline(task)
  const delayMs = item.status === 'lateDone' ? item.completedAt - due
    : item.status === 'overdueOpen' ? Math.min(now, task.staleAt || now) - due
      : 0
  return {
    id: task.id, title: task.title, link: task.link, group: task.group, mode: modeLabel(task),
    deadline: due, allDay: datePrecision(task), completedAt: item.completedAt,
    status: item.status, evidence: item.evidence, delayMs, signing: taskSigning(task),
  }
}

function sortDetails(a, b) {
  return b.delayMs - a.delayMs || (a.deadline || Infinity) - (b.deadline || Infinity) ||
    b.completedAt - a.completedAt || a.title.localeCompare(b.title, 'zh-Hans-CN')
}

export function buildTaskReport(tasks, params = {}, now = Date.now()) {
  const scope = parseScope(params)
  const team = bucket()
  const people = new Map()
  const missingTasks = []
  const personId = params.id || ''
  const details = Object.fromEntries(statusKeys.map(key => [key, []]))
  const end = Math.min(scope.to || now, now)
  const recent = calendarDays(
    beijingDay(Math.max(scope.from || 0, end - 6 * DAY_MS)),
    beijingDay(end),
  )
  const daily = new Map(recent.map(date => [date, { date, label: date.slice(5), due: 0, ...bucket() }]))
  const scoped = scopedTasks(tasks, scope)
  const relevant = personId ? scoped.filter(task => task.assignees.some(person => person.id === personId)) : scoped
  const window = { from: params.from || '', to: params.to || '' }
  function addDaily(due, item) {
    if (!due) return
    const day = daily.get(beijingDay(due))
    if (day) {
      day.due++
      count(day, item)
    }
  }
  for (const task of relevant) {
    const due = deadline(task)
    const item = teamOutcome(task, now)
    if (!personId) {
      count(team, item)
      addDaily(due, item)
    }
    const missing = []
    for (const person of task.assignees) {
      if (personId && person.id !== personId) continue
      const own = memberOutcome(task, person.id, now)
      if (!people.has(person.id)) people.set(person.id, { id: person.id, name: person.name, ...bucket() })
      count(people.get(person.id), own)
      if (personId) {
        details[own.status].push(taskRow(task, own, now))
        addDaily(due, own)
      }
      if (own.status === 'overdueOpen') missing.push({ id: person.id, name: person.name })
    }
    if (!personId && item.status === 'overdueOpen') {
      const candidates = isAny(task) && task.assignees.length > 1 ? task.assignees : []
      missingTasks.push({ ...taskRow(task, item, now), missing, candidates })
    }
  }
  const rows = [...people.values()].map(summarize)
    .sort((a, b) => b.overdue - a.overdue || b.onTime - a.onTime || a.name.localeCompare(b.name, 'zh-Hans-CN'))
  const evidence = {
    restricted: relevant.filter(task => task.detail?.result === 'restricted').length,
    scopeMissing: relevant.some(task => task.detail?.reason === 'scope'),
    taskAccessRejected: relevant.filter(task => Number(task.detail?.code) === 1470403).length,
    unavailable: relevant.filter(task => task.detail?.result === 'unavailable').length,
  }
  if (personId) {
    const subject = rows[0] || tasks.flatMap(task => task.assignees).find(person => person.id === personId)
    return {
      ok: true, window, evidence,
      person: rows[0] || (subject ? summarize({ id: subject.id, name: subject.name, ...bucket() }) : null),
      daily: [...daily.values()].map(summarize),
      groups: Object.fromEntries(statusKeys.map(key => [key, details[key].sort(sortDetails)])),
    }
  }
  return {
    ok: true,
    window,
    company: summarize(team),
    people: rows,
    overdueMissing: { tasks: missingTasks.sort(sortDetails) },
    daily: [...daily.values()].map(summarize),
    evidence: {
      ...evidence,
      unassigned: scoped.filter(task => !task.assignees.length).length,
      missingTime: rows.reduce((sum, row) => sum + row.missingTime, 0),
    },
  }
}

async function refreshSources(snapshot, authenticate, path, expires) {
  const at = Date.now()
  // An older release kept only the merged rows. They can still supply ledger-only fallback rows.
  const previousLedger = snapshot?.ledger || (snapshot?.at ? {
    at: snapshot.at, tasks: snapshot.tasks.filter(task => !task.native),
  } : null)
  let ledger
  let native
  let token
  let auth
  try {
    token = await authenticate()
  } catch (error) {
    auth = failureOf(error)
    ledger = failedLedger(error, previousLedger)
    native = failedNative(error, snapshot?.native)
  }
  if (token) {
    const started = Date.now()
    const results = await Promise.all([
      readLedger(token, path, Math.min(expires, started + LEDGER_READ_TIMEOUT), previousLedger)
        .catch(error => failedLedger(error, previousLedger)),
      readNativeTasklists(token, Math.min(expires, started + 8500), snapshot?.native),
    ])
    ledger = results[0]
    native = results[1]
  }
  return { token, source: {
    at, auth, ledger, native, tasks: mergeTaskSources(ledger, native, snapshot),
    detailPausedUntil: snapshot?.detailPausedUntil || 0,
  } }
}

function sourceInfo(source, asOf) {
  const { ledger, native, auth } = source
  return {
    tableName: '任务明细', recordCount: source.tasks.length,
    lastSyncedAt: ledger.tasks.reduce((max, task) => Math.max(max, task.updatedAt), 0),
    readAt: source.at, asOf, auth,
    ledger: { state: ledger.state, readAt: ledger.at, reason: ledger.reason, code: ledger.code },
    native: {
      state: native.state, listCount: native.listCount, failures: native.failures || 0,
      restricted: native.restricted || 0, reason: native.reason, code: native.code,
      readAt: Math.max(0, ...native.lists.map(list => list.at)),
      cached: native.lists.filter(list => list.stale).length,
    },
  }
}

function unavailableReport(source, changed) {
  const info = sourceInfo(source, Date.now())
  const restricted = [info.ledger, info.native].some(item => item.state === 'restricted')
  const authCode = info.auth?.code ? '（飞书错误码 ' + info.auth.code + '）' : ''
  const reason = info.auth ? '飞书应用鉴权失败' + authCode + '。' :
    restricted ? '飞书应用暂时无法读取任务数据，请核对任务台账和工作清单的访问授权。' :
      '本次未能读取飞书任务台账和工作清单，请稍后重试。'
  return { status: restricted ? 403 : 502, body: { ok: false, detail: reason, source: info },
    snapshot: changed ? source : null, changed }
}

export async function taskStats(action, params, snapshot) {
  const appId = process.env.FEISHU_APP_ID || ''
  const secret = process.env.FEISHU_APP_SECRET || ''
  const appToken = process.env.FEISHU_TASKSTATS_APP_TOKEN || process.env.BITABLE_APP_TOKEN || ''
  const tableId = process.env.FEISHU_TASKSTATS_TABLE_ID || ''
  if (!appId || !secret || !appToken || !tableId) {
    throw new SourceError('任务统计的应用或表格尚未配置', 'credentials')
  }
  const expires = Date.now() + 20_000
  const authenticate = () => taskToken(appId, secret, Math.min(expires, Date.now() + 4600))
  const path = '/bitable/v1/apps/' + encodeURIComponent(appToken) + '/tables/' + encodeURIComponent(tableId)
  const limited = snapshot?.ledger?.state !== 'ready' || !['ready', 'empty'].includes(snapshot?.native?.state)
  const age = Date.now() - (snapshot?.at || 0)
  const reusable = snapshot?.ledger && snapshot?.native && Array.isArray(snapshot.tasks) &&
    age < (limited ? 15_000 : SOURCE_TTL)
  const reload = !reusable || params.fresh === '1'
  let source = snapshot
  let token
  if (reload) {
    ({ source, token } = await refreshSources(snapshot?.at && Array.isArray(snapshot.tasks) ? snapshot : null, authenticate, path, expires))
    if (params.fresh === '1') {
      source.detailPausedUntil = 0
      for (const task of source.tasks) {
        if (task.detail && needsDetails(task)) task.detail = { ...task.detail, checkedAt: 0 }
      }
    }
  }
  if (!source.ledger.at && !source.native.lists.length) return unavailableReport(source, reload)

  const scope = parseScope(params)
  const candidates = [
    ...scopedTasks(source.tasks, scope),
    ...source.tasks.filter(task => task.native && scope.to && !scopeAnchor(task) && (!scope.group || task.group === scope.group)),
  ]
  const tasks = candidates.filter(task =>
    action !== 'task-person' || task.assignees.some(person => person.id === params.id))
  const hasDetails = () => !((source.detailPausedUntil || 0) > Date.now()) &&
    tasks.some(task => shouldFetchDetail(task, Date.now()))
  const collect = params.evidence === '1' && hasDetails()
  let detailFailure
  if (collect) {
    try {
      token ||= await authenticate()
      source.detailPausedUntil = await enrichTasks(tasks, token, expires)
    } catch (error) {
      detailFailure = failureOf(error)
      source.detailPausedUntil = Date.now() + 60_000
      if (accessDenied(error)) {
        const revoked = { at: Date.now(), auth: detailFailure, ledger: failedLedger(error),
          native: failedNative(error), tasks: [] }
        return unavailableReport(revoked, true)
      }
    }
  }
  const now = Date.now()
  const requestedAt = toMs(params.as_of)
  const sameReading = action === 'task-person' && !reload && toMs(params.read_at) === source.at
  const asOf = sameReading && requestedAt >= source.at && requestedAt <= now ? requestedAt : now
  const body = buildTaskReport(source.tasks, action === 'task-person' ? params : { ...params, id: '' }, asOf)
  body.source = sourceInfo(source, asOf)
  if (action === 'task-overview') {
    body.taskGroups = [...new Set(source.tasks.map(task => task.group).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'))
  }
  body.evidence = { ...body.evidence, more: hasDetails(), connection: detailFailure?.reason }
  const changed = reload || collect
  return { body, snapshot: changed ? source : null, changed }
}
