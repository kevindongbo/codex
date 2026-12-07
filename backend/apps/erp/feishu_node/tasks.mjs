// Feishu Bitable defines the report roster and task scope. Task v2 supplies member completion evidence.
import { setTimeout as wait } from 'node:timers/promises'
import { tenantToken } from './attendance.mjs'
import { beijingDay, beijingDayStart, calendarDays, DAY_MS } from './report_dates.mjs'

const API = 'https://open.feishu.cn/open-apis'
const SOURCE_TTL = 60_000
const DETAIL_TTL = 5 * 60_000
const MAX_RECORDS = 5000
const MAX_DETAILS_PER_READ = 12
const GUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

const statusKeys = [
  'onTime', 'lateDone', 'overdueOpen', 'open', 'completed',
]

class SourceError extends Error {
  constructor(message, code, stage) {
    super(message)
    this.code = code
    this.stage = stage
    this.denied = [1254004, 1254030, 1770002, 99991672, 99991679].includes(Number(code))
  }
}

async function get(token, path, query, expires, stage) {
  const remaining = expires - Date.now()
  if (remaining <= 0) throw new SourceError('读取飞书超时', 'timeout', stage)
  const url = new URL(API + path)
  url.search = new URLSearchParams(query)
  const response = await fetch(url, {
    headers: { Authorization: 'Bearer ' + token },
    redirect: 'error',
    signal: AbortSignal.timeout(Math.min(5500, remaining)),
  })
  const body = await response.json().catch(() => null)
  if (!body || typeof body.code !== 'number') {
    throw Object.assign(new SourceError('飞书返回了无效响应', 'http', stage), { httpStatus: response.status })
  }
  if (body.code !== 0) throw new SourceError('读取飞书失败', String(body.code), stage)
  return body.data || {}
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
    if (!item?.link) continue
    try {
      const link = new URL(item.link)
      const host = link.hostname.toLowerCase()
      if (link.protocol === 'https:' && !link.username && !link.password &&
          ['feishu.cn', 'larksuite.com'].some(base => host === base || host.endsWith('.' + base))) return link.href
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

export function normalizeTask(record, observedAt) {
  const fields = record.fields || {}
  const sourceId = textOf(fields['任务 ID']).trim()
  const link = taskLink(fields['任务标题'])
  const linkParams = link ? new URL(link).searchParams : null
  const linkedGuid = linkParams?.get('guid') || linkParams?.get('task_guid') || ''
  const due = toMs(fields['截止时间'])
  const allDay = typeof fields['是否全天'] === 'boolean'
    ? fields['是否全天']
    : due > 0 && due % DAY_MS === 0
  const observed = toMs(observedAt)
  return {
    id: sourceId || record.record_id,
    guid: GUID.test(sourceId) ? sourceId : GUID.test(linkedGuid || '') ? linkedGuid : '',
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
    assignees: peopleOf(fields['负责人']),
    finishers: peopleOf(fields['任务已完成人员']),
  }
}

function sameLedgerEntry(current, previous) {
  return current.guid === previous.guid && current.due === previous.due &&
    current.updatedAt === previous.updatedAt && current.done === previous.done &&
    current.completedAt === previous.completedAt && current.mode === previous.mode &&
    current.allDay === previous.allDay && current.explicitAllDay === previous.explicitAllDay &&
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
    }, expires, '读取任务台账')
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
  return { at: Date.now(), tasks: [...tasks.values()], detailPausedUntil: previous?.detailPausedUntil || 0 }
}

function datePrecision(task) {
  return typeof task.detail?.allDay === 'boolean' ? task.detail.allDay : task.allDay
}

function deadline(task) {
  if (!task.due || !datePrecision(task)) return task.due
  return beijingDayStart(beijingDay(task.due)) + DAY_MS - 1
}

function scopeAnchor(task) {
  return task.due || task.createdAt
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

function isAll(task) {
  return task.detail?.mode ? task.detail.mode === 1 : task.mode === '1' || task.mode.startsWith('会签')
}

function needsDetails(task, now) {
  if (!task.guid || !task.due) return false
  // A midnight-UTC timestamp may be an all-day date or a specific 08:00 deadline.
  if (!task.explicitAllDay && task.due % DAY_MS === 0) return true
  if (task.done && !task.completedAt) return true
  if (task.assignees.length < 2 || isAny(task)) return false
  if (task.done) return task.completedAt > deadline(task)
  return task.finishers.length > 0 || now > deadline(task)
}

function shouldFetchDetail(task, now) {
  return needsDetails(task, now) && !(task.done && task.detail?.result === 'read') &&
    now - (task.detail?.checkedAt || 0) >= DETAIL_TTL
}

async function enrichTasks(tasks, token, expires) {
  const now = Date.now()
  const queue = tasks.filter(task => shouldFetchDetail(task, now))
    .sort((a, b) => (a.detail?.checkedAt || 0) - (b.detail?.checkedAt || 0) || scopeAnchor(b) - scopeAnchor(a))
    .slice(0, MAX_DETAILS_PER_READ)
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
        }, detailEnd, '读取成员完成时间')
        const native = data.task
        const nativeCompletedAt = toMs(native?.completed_at)
        const nativeDue = toMs(native?.due?.timestamp)
        const sameDue = nativeDue && (nativeDue === task.due ||
          (native.due.is_all_day && beijingDay(nativeDue) === beijingDay(task.due)))
        const sameCompletion = native && Boolean(nativeCompletedAt) === task.done &&
          (!task.completedAt || Math.floor(nativeCompletedAt / 1000) === Math.floor(task.completedAt / 1000))
        const matching = sameDue && sameCompletion
        // Keep the Bitable revision coherent when the native task is newer than its synced row.
        const memberTimes = Object.create(null)
        if (matching) {
          const owners = new Set(task.assignees.map(person => person.id))
          for (const member of Array.isArray(native.assignee_related) ? native.assignee_related : []) {
            if (owners.has(member.id) && toMs(member.completed_at)) memberTimes[member.id] = toMs(member.completed_at)
          }
        }
        task.detail = {
          checkedAt,
          result: matching ? 'read' : 'sourceDisagrees',
          allDay: sameDue && typeof native.due?.is_all_day === 'boolean' ? native.due.is_all_day : undefined,
          mode: matching && [1, 2].includes(native.mode) ? native.mode : undefined,
          completedAt: matching ? nativeCompletedAt : 0,
          memberTimes,
        }
      } catch (error) {
        const code = Number(error.code)
        if ([99991668, 99991400].includes(code) || error.httpStatus === 429) pause = 60_000
        if ([99991672, 99991679].includes(code)) pause = DETAIL_TTL
        if (task.detail?.result === 'read') task.detail.checkedAt = checkedAt
        else task.detail = { checkedAt, result: error.denied || code === 1470403 ? 'restricted' : 'unavailable' }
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
  if (task.done) return completedOutcome(task, task.detail?.completedAt || task.completedAt, 'task')
  const due = deadline(task)
  return outcome(due && now > due ? 'overdueOpen' : 'open', false)
}

export function memberOutcome(task, personId, now) {
  const due = deadline(task)
  const credited = task.finishers.find(person => person.id === personId)
  const recorded = toMs(task.detail?.memberTimes?.[personId]) || credited?.completedAt
  const finishedAt = task.detail?.completedAt || task.completedAt

  const single = task.assignees.length === 1
  // In a multi-owner or-sign task, only a single, identifiable finisher earns individual credit.
  const knownSharedFinisher = task.finishers.length === 1 && task.assignees.some(person => person.id === task.finishers[0].id)
  if (isAny(task) && !single) {
    if (!task.done || !knownSharedFinisher || !credited) return null
    return completedOutcome(task, recorded || finishedAt, 'sharedFinisher')
  }
  if (recorded) return completedOutcome(task, recorded, 'member')
  if (task.done && single) return completedOutcome(task, finishedAt, 'soleAssignee')

  if (credited || (task.done && isAll(task))) {
    if (!due) return outcome('completed', true)
    if ((task.done && finishedAt && finishedAt <= due) ||
        (task.observedAt && task.observedAt <= due)) return outcome('onTime', true, 0, 'confirmedBeforeDeadline')
    return outcome('completed', true, 0, 'ledger')
  }
  if (task.done) return null
  return outcome(due && now > due ? 'overdueOpen' : 'open', false)
}

function bucket() {
  return { total: 0, done: 0, ...Object.fromEntries(statusKeys.map(key => [key, 0])) }
}

function count(result, item) {
  result.total++
  if (item.done) result.done++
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

function taskRow(task, item, now) {
  const due = deadline(task)
  const delayMs = item.status === 'lateDone' ? item.completedAt - due
    : item.status === 'overdueOpen' ? now - due
      : 0
  return {
    id: task.id, title: task.title, link: task.link, group: task.group, mode: task.mode,
    deadline: due, allDay: datePrecision(task), completedAt: item.completedAt,
    status: item.status, evidence: item.evidence, delayMs,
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
  const personId = params.id || params.person || ''
  const details = Object.fromEntries(statusKeys.map(key => [key, []]))
  const end = Math.min(scope.to || now, now)
  const recent = calendarDays(
    beijingDay(Math.max(scope.from || 0, end - 6 * DAY_MS)),
    beijingDay(end),
  )
  const daily = new Map(recent.map(date => [date, { date, label: date.slice(5), due: 0, ...bucket() }]))
  const scoped = scopedTasks(tasks, scope)
  for (const task of scoped) {
    const item = teamOutcome(task, now)
    count(team, item)
    if (task.due) {
      const day = daily.get(beijingDay(task.due))
      if (day) {
        day.due++
        count(day, item)
      }
    }
    const missing = []
    for (const person of task.assignees) {
      const own = memberOutcome(task, person.id, now)
      if (!own) continue
      if (!people.has(person.id)) people.set(person.id, { id: person.id, name: person.name, ...bucket() })
      count(people.get(person.id), own)
      if (person.id === personId) details[own.status].push(taskRow(task, own, now))
      if (own.status === 'overdueOpen') missing.push({ id: person.id, name: person.name })
    }
    if (item.status === 'overdueOpen') {
      const candidates = isAny(task) && task.assignees.length > 1 ? task.assignees : []
      missingTasks.push({ ...taskRow(task, item, now), missing, candidates })
    }
  }
  const rows = [...people.values()].map(summarize)
    .sort((a, b) => b.overdue - a.overdue || b.onTime - a.onTime || a.name.localeCompare(b.name, 'zh-Hans-CN'))
  if (params.id) {
    return {
      ok: true,
      person: rows.find(person => person.id === params.id) || null,
      groups: Object.fromEntries(statusKeys.map(key => [key, details[key].sort(sortDetails)])),
    }
  }
  return {
    ok: true,
    window: { from: params.from || '', to: params.to || '' },
    company: summarize(team),
    people: rows,
    overdueMissing: { tasks: missingTasks.sort(sortDetails) },
    daily: [...daily.values()].map(summarize),
    evidence: { unassigned: scoped.filter(task => !task.assignees.length).length },
  }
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
  let token
  const current = Boolean(snapshot?.at && Array.isArray(snapshot.tasks))
  const scope = parseScope(params)
  const matchingDetail = action === 'task-person' && current && toMs(params.read_at) === snapshot.at
  const enrichment = params.evidence === '1'
  const reload = !current || params.fresh === '1' ||
    (!enrichment && !matchingDetail && Date.now() - snapshot.at >= SOURCE_TTL)
  let source = snapshot
  if (reload) {
    token = await tenantToken(appId, secret)
    const path = '/bitable/v1/apps/' + encodeURIComponent(appToken) + '/tables/' + encodeURIComponent(tableId)
    source = await readLedger(token, path, expires, current ? snapshot : null)
  }
  const tasks = scopedTasks(source.tasks, scope).filter(task =>
    action !== 'task-person' || task.assignees.some(person => person.id === params.id))
  const hasDetails = () => !((source.detailPausedUntil || 0) > Date.now()) &&
    tasks.some(task => shouldFetchDetail(task, Date.now()))
  const collected = enrichment && hasDetails()
  if (collected) {
    token ||= await tenantToken(appId, secret)
    source.detailPausedUntil = await enrichTasks(tasks, token, expires)
  }
  const now = Date.now()
  const requestedAt = toMs(params.as_of)
  const sameReading = matchingDetail && toMs(params.read_at) === source.at
  const asOf = sameReading && requestedAt >= source.at && requestedAt <= now ? requestedAt : now
  const body = buildTaskReport(source.tasks, action === 'task-person' ? params : { ...params, id: '' }, asOf)
  body.source = {
    tableName: '任务明细',
    recordCount: source.tasks.length,
    lastSyncedAt: source.tasks.reduce((max, task) => Math.max(max, task.updatedAt), 0),
    readAt: source.at,
    asOf,
  }
  body.evidence = { ...body.evidence, more: hasDetails() }
  const changed = reload || collected
  return { body, snapshot: changed ? source : null, changed }
}
