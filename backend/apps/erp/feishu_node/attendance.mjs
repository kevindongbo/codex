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
}

function labelOf(code) {
  if (!code) return ''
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
  if (!Number.isFinite(seconds) || seconds <= 0) return ''
  const date = new Date(seconds * 1000)
  const hours = String(date.getHours()).padStart(2, '0')
  const minutes = String(date.getMinutes()).padStart(2, '0')
  return hours + ':' + minutes
}

function recordText(record, resultCode) {
  const label = labelOf(resultCode)
  if (!label) return ''
  const time = record ? clockText(record.check_time) : ''
  return label + '(' + (time || '-') + ')'
}

/**
 * Turn Feishu user_task results plus approved remedies and approvals into the
 * report layout: row 1 name/department + block titles, row 2 dates, then rows.
 *
 * options.approvals: Map "userId|day" -> { outs, leaves, trips } of { start, end }
 * options.remedies:  Map "userId|day" -> [{ workType: 1|2, time: 'HH:MM' }]
 */
export function buildMatrix(tasks, options = {}) {
  const approvals = options.approvals || new Map()
  const remedies = options.remedies || new Map()

  const dateSet = new Set()
  for (const task of tasks) {
    if (task && task.day) {
      for (const _record of task.records || []) dateSet.add(task.day)
    }
  }
  for (const key of approvals.keys()) dateSet.add(Number(key.split('|')[1]))
  for (const key of remedies.keys()) dateSet.add(Number(key.split('|')[1]))
  const days = Array.from(dateSet).sort((a, b) => a - b)

  const people = new Map()
  const directory = options.people || new Map()

  const bucketOf = (userId, name, day) => {
    const known = directory.get(userId) || {}
    if (!people.has(userId)) {
      people.set(userId, {
        name: known.name || name || userId,
        department: known.department || '',
        days: new Map(),
      })
    }
    const person = people.get(userId)
    if (!person.days.has(day)) person.days.set(day, { punches: [], shifts: [], shift: '' })
    return person.days.get(day)
  }

  for (const task of tasks) {
    if (!task || !task.day) continue
    const userId = task.user_id || task.employee_name
    const bucket = bucketOf(userId, task.employee_name, task.day)
    for (const record of task.records || []) {
      const shiftTokens = []
      const shiftIn = clockText(record.check_in_shift_time)
      const shiftOut = clockText(record.check_out_shift_time)
      if (!bucket.shift && shiftIn && shiftOut && shiftIn !== shiftOut) {
        bucket.shift = shiftIn + '-' + shiftOut
      }
      const inTime = record.check_in_record ? clockText(record.check_in_record.check_time) : ''
      const outTime = record.check_out_record ? clockText(record.check_out_record.check_time) : ''
      if (inTime) bucket.punches.push({ time: inTime, field: !!record.check_in_record.is_field })
      if (outTime) bucket.punches.push({ time: outTime, field: !!record.check_out_record.is_field })
      const inToken = recordText(record.check_in_record, record.check_in_result)
      const outToken = recordText(record.check_out_record, record.check_out_result)
      if (inToken) shiftTokens.push(inToken)
      if (outToken) shiftTokens.push(outToken)
      if (shiftTokens.length) bucket.shifts.push(shiftTokens.join(','))
    }
  }

  const clock = (value) => {
    const match = /(\d{1,2}):(\d{2})/.exec(String(value || ''))
    return match ? String(match[1]).padStart(2, '0') + ':' + match[2] : ''
  }
  const range = (item) => {
    const start = clock(item.start)
    const end = clock(item.end)
    if (!start || !end) return ''
    return start + '-' + end
  }

  const dayNumber = (value) => {
    const match = /(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ''))
    return match ? Number(match[1] + match[2] + match[3]) : 0
  }

  // Feishu repeats one approval on every date it covers. Keep it on its start
  // date only, so a two-day leave is not counted twice.
  for (const [key, record] of approvals) {
    const parts = key.split('|')
    const person = people.get(parts[0])
    const bucket = person && person.days.get(Number(parts[1]))
    if (!bucket) continue
    for (const out of record.outs || []) {
      if (dayNumber(out.start) && dayNumber(out.start) !== Number(parts[1])) continue
      const label = range(out)
      if (label) bucket.shifts.push('外出(' + label + ')')
    }
    for (const trip of record.trips || []) {
      if (dayNumber(trip.start) && dayNumber(trip.start) !== Number(parts[1])) continue
      const label = range(trip)
      if (label) bucket.shifts.push('出差(' + label + ')')
    }
    for (const overtime of record.overtime || []) {
      if (dayNumber(overtime.start) && dayNumber(overtime.start) !== Number(parts[1])) continue
      const label = range(overtime)
      if (label) bucket.shifts.push('加班(' + label + ')')
    }
    for (const leave of record.leaves || []) {
      if (dayNumber(leave.start) && dayNumber(leave.start) !== Number(parts[1])) continue
      const name = (leave.i18n_names && (leave.i18n_names.ch || leave.i18n_names.en)) || '请假'
      const interval = Number(leave.interval) || 0
      let days = 1
      if (interval > 0) {
        days = leave.unit === 3 ? interval / 86400 : interval / 28800
        days = Math.max(0.5, Math.round(days * 2) / 2)
      }
      bucket.shifts.push(name + '(' + days + '天)')
    }
  }

  for (const [key, list] of remedies) {
    const parts = key.split('|')
    const person = people.get(parts[0])
    const bucket = person && person.days.get(Number(parts[1]))
    if (!bucket) continue
    for (const remedy of list) {
      if (!remedy.time) continue
      const label = remedy.workType === 1 ? '补卡上班' : '补卡下班'
      bucket.shifts.push(label + '(' + remedy.time + ')')
    }
  }

  const punchColumns = days.length
  const offset = 2
  const width = offset + punchColumns * 3
  const header1 = new Array(width).fill('')
  header1[0] = '姓名'
  header1[1] = '部门'
  header1[offset] = '排班时间'
  header1[offset + punchColumns] = '打卡时间'
  header1[offset + punchColumns * 2] = '每日考勤结果'
  const header2 = new Array(width).fill('')
  header2[0] = ''
  header2[1] = ''
  days.forEach((day, index) => {
    header2[offset + index] = dayIso(day)
    header2[offset + punchColumns + index] = dayIso(day)
    header2[offset + punchColumns * 2 + index] = dayIso(day)
  })

  const rows = [header1, header2]
  for (const person of people.values()) {
    const row = new Array(width).fill('')
    row[0] = person.name
    row[1] = person.department
    days.forEach((day, index) => {
      const bucket = person.days.get(day)
      if (!bucket) return
      const times = bucket.punches.map((punch) => punch.time + (punch.field ? '外勤' : ''))
      row[offset + index] = bucket.shift || '-'
      row[offset + punchColumns + index] = times.length ? times.join(',') : '-'
      row[offset + punchColumns * 2 + index] = bucket.shifts.length ? bucket.shifts.join(';') : '-'
    })
    rows.push(row)
  }

  let remedyCount = 0
  for (const list of remedies.values()) remedyCount += list.length
  let outingCount = 0
  let leaveCount = 0
  let overtimeCount = 0
  for (const record of approvals.values()) {
    outingCount += (record.outs || []).length + (record.trips || []).length
    leaveCount += (record.leaves || []).length
    overtimeCount += (record.overtime || []).length
  }

  return {
    matrix: rows,
    meta: {
      days: days.map(dayIso),
      people: people.size,
      remedies: remedyCount,
      outings: outingCount,
      leaves: leaveCount,
      overtime: overtimeCount,
      from: days.length ? dayIso(days[0]) : options.from || '',
      to: days.length ? dayIso(days[days.length - 1]) : options.to || '',
    },
  }
}

export async function pullAttendance(from, to) {
  const credentials = await loadCredentials()
  if (!credentials.appId || !credentials.appSecret) {
    throw Object.assign(new Error('考勤同步所用的飞书应用凭证尚未配置'), { code: 'credentials' })
  }
  const token = await tenantToken(credentials.appId, credentials.appSecret)

  // `/contact/v3/scopes` is the authoritative list of people this app may see.
  // `find_by_department` also returns colleagues outside the app's availability
  // scope (they have no usable records), so the roster stays scopes-only.
  const openIdSet = new Set()
  let pageToken = ''
  do {
    const query = '?page_size=50' + (pageToken ? '&page_token=' + encodeURIComponent(pageToken) : '')
    const scopes = await feishu(token, '/contact/v3/scopes' + query)
    for (const id of scopes.user_ids || []) openIdSet.add(id)
    pageToken = scopes.has_more ? scopes.page_token || '' : ''
    if (openIdSet.size > 5000) throw new Error("通讯录范围超出单次报表上限")
  } while (pageToken)

  const openIds = Array.from(openIdSet)

  const directory = []
  const seenUsers = new Set()
  for (const chunk of chunks(openIds, 50)) {
    const query = '?user_id_type=open_id&user_ids=' + chunk.map(encodeURIComponent).join('&user_ids=')
    const data = await feishu(token, '/contact/v3/users/batch' + query)
    for (const user of data.items || []) {
      if (!user.open_id || seenUsers.has(user.open_id)) continue
      seenUsers.add(user.open_id)
      directory.push({
        openId: user.open_id,
        userId: user.user_id,
        name: user.name,
        departmentIds: user.department_ids || [],
      })
    }
  }

  const departmentIds = []
  for (const user of directory) {
    for (const id of user.departmentIds) {
      if (id !== '0' && !departmentIds.includes(id)) departmentIds.push(id)
    }
  }
  const departmentNames = new Map()
  for (const chunk of chunks(departmentIds, 50)) {
    const query =
      '?department_id_type=open_department_id&department_ids=' +
      chunk.map(encodeURIComponent).join('&department_ids=')
    const data = await feishu(token, '/contact/v3/departments/batch' + query)
    for (const department of data.items || []) {
      if (department.open_department_id && department.name) {
        departmentNames.set(department.open_department_id, department.name)
      }
    }
  }
  const peopleDirectory = new Map()
  for (const user of directory) {
    const names = user.departmentIds.map((id) => departmentNames.get(id)).filter(Boolean)
    if (!user.userId) continue
    peopleDirectory.set(user.userId, { name: user.name, department: names.join(' / ') })
  }

  const userIds = directory.map((user) => user.userId).filter(Boolean)
  if (!userIds.length) throw Object.assign(new Error('飞书应用的通讯录可见范围内没有可用于查询考勤的成员'), { code: 'roster' })

  const tasks = []
  for (const chunk of chunks(userIds, 50)) {
    const data = await feishu(
      token,
      '/attendance/v1/user_tasks/query?employee_type=employee_id',
      {
        method: 'POST',
        body: JSON.stringify({
          user_ids: chunk,
          check_date_from: toDayNumber(from),
          check_date_to: toDayNumber(to),
          need_overtime_result: false,
        }),
      },
    )
    for (const task of data.user_task_results || []) tasks.push(task)
  }

  // Approved 补卡 (status 2) — Feishu already folds them into the punch records,
  // but we surface them so the panel can show why a day counts.
  const remedies = new Map()
  const rangeStart = Math.floor(new Date(from + 'T00:00:00+08:00').getTime() / 1000)
  const rangeEnd = Math.floor(new Date(to + 'T23:59:59+08:00').getTime() / 1000)
  for (const chunk of chunks(userIds, 50)) {
    const data = await feishu(
      token,
      '/attendance/v1/user_task_remedys/query?employee_type=employee_id',
      {
        method: 'POST',
        body: JSON.stringify({
          user_ids: chunk,
          check_time_from: String(rangeStart),
          check_time_to: String(rangeEnd),
          check_date_type: 'PeriodTime',
          status: 2,
        }),
      },
    )
    for (const remedy of data.user_remedys || []) {
      const key = remedy.user_id + '|' + remedy.remedy_date
      if (!remedies.has(key)) remedies.set(key, [])
      remedies.get(key).push({
        workType: remedy.work_type,
        time: clockText(remedy.time) || clockText(remedy.remedy_time),
      })
    }
  }

  // Approved 外出 / 出差 / 请假 stay outside the punch records, so they need to
  // reach the panel as their own statements.
  const approvals = new Map()
  for (const chunk of chunks(userIds, 50)) {
    const data = await feishu(
      token,
      '/attendance/v1/user_approvals/query?employee_type=employee_id',
      {
        method: 'POST',
        body: JSON.stringify({
          user_ids: chunk,
          check_date_from: toDayNumber(from),
          check_date_to: toDayNumber(to),
          check_date_type: 'PeriodTime',
        }),
      },
    )
    for (const record of data.user_approvals || []) {
      const key = record.user_id + '|' + Number(record.date)
      const current = approvals.get(key) || { outs: [], leaves: [], trips: [], overtime: [] }
      if (!current.overtime) current.overtime = []
      for (const out of record.outs || []) current.outs.push({ start: out.start_time, end: out.end_time })
      for (const trip of record.trips || []) current.trips.push({ start: trip.start_time, end: trip.end_time })
      for (const overtime of record.overtime_works || []) {
        current.overtime.push({ start: overtime.start_time, end: overtime.end_time })
      }
      for (const leave of record.leaves || []) {
        current.leaves.push({ start: leave.start_time, end: leave.end_time, i18n_names: leave.i18n_names })
      }
      approvals.set(key, current)
    }
  }

  const built = buildMatrix(tasks, {
    from,
    to,
    people: peopleDirectory,
    remedies,
    approvals,
  })
  return {
    ...built,
    meta: {
      ...built.meta,
      people: directory.length,
      pulledAt: new Date().toISOString(),
    },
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
