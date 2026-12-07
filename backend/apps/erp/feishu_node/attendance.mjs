import { createHash } from 'node:crypto'
import { beijingDayStart, calendarDays, DAY_MS } from './report_dates.mjs'

// Adapted from kevindongbo/deekpseek-FSZY, attendance-board/index.js.
const DEFAULT_BASE = 'https://open.feishu.cn/open-apis'

const RESULT_LABELS = {
  Normal: '正常',
  Lack: '缺卡',
  Todo: '尚未打卡',
  NoNeedCheck: '无需打卡',
  Early: '早退',
  Late: '迟到',
  SeriousLate: '严重迟到',
  Absenteeism: '旷工',
  OnBusiness: '出差',
  Out: '外出',
  NotSigned: '未打卡',
  Invalid: '无效打卡',
}

function labelOf(code) {
  if (!code || code === 'None') return ''
  return RESULT_LABELS[code] || String(code)
}

function loadCredentials() {
  return { appId: process.env.FEISHU_APP_ID || '', appSecret: process.env.FEISHU_APP_SECRET || '' }
}

function apiBase() {
  return DEFAULT_BASE
}

async function requestJson(url, init, noRetry = false) {
  let lastError = null
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetch(url, init)
      let body = null
      try {
        body = await response.json()
      } catch {
        /* non-JSON body */
      }
      if (!body) throw Object.assign(new Error('飞书返回非 JSON 响应'), { httpStatus: response.status })
      return body
    } catch (error) {
      lastError = error
      const message = String((error && error.message) || error)
      const retryable =
        /fetch failed|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|network|aborted/i.test(message) ||
        (error && (error.name === 'TimeoutError' || error.name === 'AbortError'))
      if (noRetry || !retryable || attempt === 2) break
      await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)))
    }
  }
  const message = String((lastError && lastError.message) || lastError)
  if (/fetch failed|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|network|aborted/i.test(message)) {
    const error = new Error('连接飞书失败（网络异常），请检查网络后重试')
    error.network = true
    throw error
  }
  throw lastError
}

async function feishu(token, path, { noRetry, ...init } = {}) {
  const body = await requestJson(apiBase() + path, {
    ...init,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      Authorization: 'Bearer ' + token,
      ...(init.headers || {}),
    },
    signal: AbortSignal.timeout(noRetry ? 5500 : 10000),
  }, noRetry)
  if (body.code !== 0) {
    const error = new Error(body.msg || '飞书接口调用失败')
    error.stage = path.startsWith('/contact/') ? '读取通讯录' : path.startsWith('/attendance/') ? '读取考勤' : '访问考勤发布表'
    error.feishuCode = body.code
    error.logId = body.error && body.error.log_id
    error.denied = body.code === 99991672 || body.code === 99991663 || body.code === 99991679
    throw error
  }
  return body.data || {}
}

async function tenantToken(appId, appSecret) {
  const body = await requestJson(apiBase() + '/auth/v3/tenant_access_token/internal', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
    signal: AbortSignal.timeout(8000),
  })
  if (!body || body.code !== 0 || !body.tenant_access_token) {
    const error = new Error((body && body.msg) || '获取 tenant_access_token 失败')
    error.stage = '应用认证'
    error.feishuCode = body && body.code
    throw error
  }
  return body.tenant_access_token
}

function chunks(items, size) {
  const out = []
  for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size))
  return out
}

function toDayNumber(iso) {
  return Number(String(iso).replace(/-/g, ''))
}

function dayIso(dayNumber) {
  const text = String(dayNumber)
  return text.slice(0, 4) + '-' + text.slice(4, 6) + '-' + text.slice(6, 8)
}

function clockText(timestamp) {
  const seconds = Number(timestamp)
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds >= 253402214400) return ''
  return new Date(seconds * 1000 + 8 * 3600000).toISOString().slice(11, 16)
}

function recordText(record, resultCode) {
  const label = labelOf(resultCode)
  if (!label) return ''
  const time = record ? clockText(record.check_time) : ''
  return label + '(' + (time || '-') + ')'
}

function punchInterval(start, end, workDate) {
  const a = Number(start)
  const b = Number(end)
  if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 0 || b <= a || b - a > 86400) return null
  const midnight = beijingDayStart(workDate) / 1000
  const interval = [(a - midnight) / 60, (b - midnight) / 60]
  return interval[0] >= -1440 && interval[1] <= 2880 ? interval : null
}

function approvalTime(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(value)) return NaN
  const iso = value.replace(' ', 'T')
  return Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/.test(iso) ? iso : iso + '+08:00')
}

function approvalPortion(item, day) {
  const midnight = beijingDayStart(day)
  const start = Math.max(midnight, approvalTime(item.start))
  const end = Math.min(midnight + DAY_MS, approvalTime(item.end))
  return end > start ? [(start - midnight) / 60000, (end - midnight) / 60000] : null
}

function clockAtMinute(minute) {
  const rounded = Math.floor(minute)
  return String(Math.floor(rounded / 60)).padStart(2, '0') + ':' + String(rounded % 60).padStart(2, '0')
}

export function buildMatrix(tasks, options = {}) {
  const approvals = options.approvals || new Map()
  const remedies = options.remedies || new Map()
  const directory = options.people || new Map()
  const dateSet = new Set(tasks.filter(task => task?.day).map(task => Number(task.day)))
  for (const key of [...approvals.keys(), ...remedies.keys()]) dateSet.add(Number(key.split('|')[1]))
  const days = options.from && options.to ? calendarDays(options.from, options.to).map(toDayNumber)
    : [...dateSet].filter(Number.isFinite).sort((a, b) => a - b)
  const includedDays = new Set(days)
  const people = new Map()
  const returnedDays = new Set()

  function personOf(userId, name) {
    const known = directory.get(userId)
    if (!people.has(userId)) people.set(userId, {
      name: known?.name || name || userId,
      department: known?.department || '',
      days: new Map(),
    })
    return people.get(userId)
  }
  function bucketOf(userId, name, day) {
    const person = personOf(userId, name)
    if (!person.days.has(day)) person.days.set(day, {
      punches: [], results: new Set(), shift: '', work: [], scheduled: [],
      leave: [], approvedWork: [], overtime: [], upstreamPending: false, incompletePunch: false, hasResult: false,
    })
    return person.days.get(day)
  }
  for (const userId of directory.keys()) personOf(userId)

  for (const task of tasks) {
    const day = Number(task?.day)
    const userId = task?.user_id || task?.employee_name
    if (!userId || !includedDays.has(day) || !task.records?.length) continue
    const date = dayIso(day)
    const bucket = bucketOf(userId, task.employee_name, day)
    for (const record of task.records) {
      const planned = punchInterval(record.check_in_shift_time, record.check_out_shift_time, date)
      if (planned) {
        bucket.scheduled.push(planned)
        if (!bucket.shift && planned[0] >= 0) {
          bucket.shift = clockText(record.check_in_shift_time) + '-' + clockText(record.check_out_shift_time)
        }
      }
      const first = record.check_in_record
      const last = record.check_out_record
      if ((clockText(first?.check_time) && record.check_out_result === 'Todo') ||
          (clockText(last?.check_time) && record.check_in_result === 'Todo')) bucket.incompletePunch = true
      const unconfirmed = [first, last].some(punch => punch?.check_result === 'PendingApproval') ||
        [record.check_in_result_supplement, record.check_out_result_supplement].includes('CardReplacementApplication')
      if (unconfirmed) bucket.upstreamPending = true
      for (const [punch, status] of [[first, record.check_in_result], [last, record.check_out_result]]) {
        const clock = clockText(punch?.check_time)
        if (clock) bucket.punches.push(clock + (punch.is_field ? '外勤' : ''))
        const text = recordText(punch, status)
        if (text) bucket.results.add(text)
        if (clock || text) bucket.hasResult = true
        if (status === 'Todo') bucket.upstreamPending = true
      }
      const worked = punchInterval(first?.check_time, last?.check_time, date)
      if (worked && !unconfirmed && ![record.check_in_result, record.check_out_result].includes('Invalid')) bucket.work.push(worked)
    }
  }

  const allApprovals = new Map()
  for (const [key, record] of approvals) {
    const [userId] = key.split('|')
    for (const [type, label] of [['outs', '外出'], ['trips', '出差'], ['overtime', '加班'], ['leaves', '请假']]) {
      for (const item of record[type] || []) {
        const identity = JSON.stringify([userId, type, item.id || '', item.start, item.end, item.name || ''])
        allApprovals.set(identity, { ...item, userId, type, label: item.name || label })
      }
    }
  }
  for (const item of allApprovals.values()) {
    for (const day of days) {
      const portion = approvalPortion(item, dayIso(day))
      if (!portion) continue
      const bucket = bucketOf(item.userId, '', day)
      const text = clockAtMinute(portion[0]) + '-' + clockAtMinute(portion[1])
      bucket.results.add(item.label + '(' + text + ')')
      if (item.type === 'leaves') bucket.leave.push(portion)
      else if (item.type === 'overtime') bucket.overtime.push(portion)
      else bucket.approvedWork.push(portion)
    }
  }

  for (const [key, list] of remedies) {
    const [userId, date] = key.split('|')
    const day = Number(date)
    if (!includedDays.has(day)) continue
    for (const remedy of list) {
      if (!remedy.time) continue
      const label = Number(remedy.workType) === 1 ? '补卡上班' : '补卡下班'
      bucketOf(userId, '', day).results.add(label + '(' + remedy.time + ')')
    }
  }

  const labels = days.map(dayIso)
  const headings = ['排班时间', '打卡时间', '每日考勤结果']
  const header = ['姓名', '部门', ...headings.flatMap(label => days.map((_, index) => index ? '' : label))]
  const matrix = [header, ['', '', ...headings.flatMap(() => labels)]]
  const facts = []
  const personKeys = []
  for (const [id, person] of people) {
    personKeys.push(createHash('sha256').update(String(id)).digest('hex').slice(0, 24))
    const lookup = {}
    for (const [day, data] of person.days) {
      if (!data.hasResult && !data.upstreamPending && !data.scheduled.length && !data.results.size) continue
      returnedDays.add(day)
      lookup[dayIso(day)] = {
        work: data.work,
        scheduled: data.scheduled,
        leave: data.leave,
        approvedWork: data.approvedWork,
        overtime: data.overtime,
        hasResult: data.hasResult,
        upstreamPending: data.upstreamPending,
        incompletePunch: data.incompletePunch,
      }
    }
    facts.push(lookup)
    matrix.push([
      person.name, person.department,
      ...days.map(day => person.days.get(day)?.shift || ''),
      ...days.map(day => [...new Set(person.days.get(day)?.punches || [])].join(',')),
      ...days.map(day => [...(person.days.get(day)?.results || [])].join(';')),
    ])
  }
  const coveredDays = [...returnedDays].sort((a, b) => a - b).map(dayIso)
  return {
    matrix, facts, personKeys,
    meta: {
      days: labels,
      coveredDays,
      lastReturnedDay: coveredDays.at(-1) || null,
      missingResultDays: labels.filter(date => !returnedDays.has(toDayNumber(date))),
      people: people.size,
      from: labels[0] || options.from || '',
      to: labels.at(-1) || options.to || '',
    },
  }
}

async function readAttendanceRoster(token) {
  // Keep the existing access boundary: only users returned by this application's contact scope.
  const openIds = new Set()
  const seenPages = new Set()
  let hasIndirectScope = false
  let pageToken = ''
  do {
    const query = '?page_size=50' + (pageToken ? '&page_token=' + encodeURIComponent(pageToken) : '')
    const scopes = await feishu(token, '/contact/v3/scopes' + query)
    for (const id of scopes.user_ids || []) openIds.add(id)
    if (scopes.department_ids?.length || scopes.group_ids?.length) hasIndirectScope = true
    pageToken = scopes.has_more ? scopes.page_token || '' : ''
    if (scopes.has_more && (!pageToken || seenPages.has(pageToken)) || openIds.size > 5000) {
      throw Object.assign(new Error('飞书通讯录范围读取不完整，请联系管理员核对应用可见范围'), { code: 'incomplete' })
    }
    seenPages.add(pageToken)
  } while (pageToken)

  const seenUsers = new Set()
  const employees = []
  for (const batch of chunks([...openIds], 50)) {
    const query = '?user_id_type=open_id&user_ids=' + batch.map(encodeURIComponent).join('&user_ids=')
    const data = await feishu(token, '/contact/v3/users/batch' + query)
    for (const user of data.items || []) {
      if (!openIds.has(user.open_id) || !user.user_id || seenUsers.has(user.user_id)) continue
      seenUsers.add(user.user_id)
      employees.push(user)
    }
  }
  if (!employees.length) throw Object.assign(new Error('飞书应用可见范围内没有可用于考勤查询的成员'), { code: 'roster' })

  const departmentIds = [...new Set(employees.flatMap(user => user.department_ids || []).filter(id => id !== '0'))]
  const departmentNames = new Map()
  for (const batch of chunks(departmentIds, 50)) {
    const query = '?department_id_type=open_department_id&department_ids=' + batch.map(encodeURIComponent).join('&department_ids=')
    const data = await feishu(token, '/contact/v3/departments/batch' + query)
    for (const department of data.items || []) departmentNames.set(department.open_department_id, department.name)
  }
  const members = employees.map(user => [user.user_id, {
    name: user.name, department: (user.department_ids || []).map(id => departmentNames.get(id)).filter(Boolean).join(' / '),
  }])
  return { members, hasIndirectScope, omittedPeople: Math.max(0, openIds.size - members.length) }
}

export async function pullAttendance(from, to, roster) {
  const credentials = loadCredentials()
  if (!credentials.appId || !credentials.appSecret) {
    throw Object.assign(new Error('考勤同步所用的飞书应用凭证尚未配置'), { code: 'credentials' })
  }
  const token = await tenantToken(credentials.appId, credentials.appSecret)
  const cachedRoster = Array.isArray(roster?.members) && roster.members.length > 0
  const directorySnapshot = cachedRoster ? roster : await readAttendanceRoster(token)
  const directory = new Map(directorySnapshot.members)

  const tasks = []
  const remedies = new Map()
  const approvals = new Map()
  const unavailable = new Set()
  const query = (endpoint, payload, suffix = '') => feishu(
    token, '/attendance/v1/' + endpoint + '/query?employee_type=employee_id' + suffix,
    { method: 'POST', body: JSON.stringify(payload) },
  )
  async function readBatch(dates, batch) {
    const rangeStart = Math.floor(beijingDayStart(dates[0]) / 1000)
    const rangeEnd = Math.floor((beijingDayStart(dates.at(-1)) + DAY_MS - 1) / 1000)
    const queryDates = { check_date_from: toDayNumber(dates[0]), check_date_to: toDayNumber(dates.at(-1)) }
    const result = await query('user_tasks', {
      user_ids: batch, ...queryDates, need_overtime_result: false,
    }, '&ignore_invalid_users=true')
    if (result.user_task_results != null && !Array.isArray(result.user_task_results)) {
      throw Object.assign(new Error('飞书没有返回完整的打卡结果，请重试'), { code: 'incomplete' })
    }
    const excluded = new Set([...(result.invalid_user_ids || []), ...(result.unauthorized_user_ids || [])])
    const valid = batch.filter(id => !excluded.has(id))
    const visible = new Set(valid)
    for (const id of batch) if (excluded.has(id)) unavailable.add(id)
    tasks.push(...(result.user_task_results || []).filter(item => visible.has(item.user_id)))
    if (!valid.length) return
    const [remedyData, approvalData] = await Promise.all([
      query('user_task_remedys', {
        user_ids: valid, check_time_from: String(rangeStart), check_time_to: String(rangeEnd),
        check_date_type: 'PeriodTime', status: 2,
      }),
      query('user_approvals', { user_ids: valid, ...queryDates, check_date_type: 'PeriodTime', status: 2 }),
    ])
    for (const remedy of remedyData.user_remedys || []) {
      if (!visible.has(remedy.user_id)) continue
      const key = remedy.user_id + '|' + remedy.remedy_date
      if (!remedies.has(key)) remedies.set(key, [])
      remedies.get(key).push({
        workType: remedy.work_type, time: clockText(remedy.time) || clockText(remedy.remedy_time),
      })
    }
    for (const record of approvalData.user_approvals || []) {
      if (!visible.has(record.user_id)) continue
      const key = record.user_id + '|' + Number(record.date)
      const combined = approvals.get(key) || { outs: [], leaves: [], trips: [], overtime: [] }
      for (const [key, source] of [['outs', 'outs'], ['trips', 'trips'], ['overtime', 'overtime_works'], ['leaves', 'leaves']]) {
        for (const item of record[source] || []) {
          const name = source === 'leaves' ? item.i18n_names?.ch || '' : ''
          combined[key].push({ id: item.approval_id, start: item.start_time, end: item.end_time, name })
        }
      }
      approvals.set(key, combined)
    }
  }
  const batches = chunks(calendarDays(from, to), 31).flatMap(dates =>
    chunks([...directory.keys()], 50).map(batch => [dates, batch]))
  for (const group of chunks(batches, 3)) {
    await Promise.all(group.map(([dates, batch]) => readBatch(dates, batch)))
  }
  const built = buildMatrix(tasks, { from, to, people: directory, remedies, approvals })
  return {
    ...built,
    meta: {
      ...built.meta,
      unavailablePeople: unavailable.size + directorySnapshot.omittedPeople,
      hasIndirectScope: directorySnapshot.hasIndirectScope,
      pulledAt: new Date().toISOString(),
    },
    roster: cachedRoster ? undefined : directorySnapshot,
  }
}

function shareNumber(value) {
  const number = Number(value)
  if (!Number.isFinite(number)) return 0
  return Math.max(0, Math.min(100000, Math.round(number * 10) / 10))
}

export function buildShareRecords(rows, rangeLabel) {
  return rows.map((row) => {
    const rate = row.rate == null || !Number.isFinite(Number(row.rate)) ? '' : Math.round(Number(row.rate) * 100) + '%'
    return {
      姓名: String(row.name || '').slice(0, 120),
      部门: String(row.department || '').slice(0, 120),
      统计区间: rangeLabel,
      出勤天数: shareNumber(row.present),
      缺勤天数: shareNumber(row.absence),
      工时: shareNumber(row.hours),
      出勤率: rate,
      缺卡: shareNumber(row.missing),
      补卡: shareNumber(row.remedies),
      外出: shareNumber(row.outing),
      请假: shareNumber(row.leave),
      更新时间: new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 16).replace('T', ' '),
    }
  })
}


export { feishu, tenantToken, loadCredentials }
