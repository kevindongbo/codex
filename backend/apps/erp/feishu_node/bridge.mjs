import { createHash } from 'node:crypto'
import { buildShareRecords, feishu, loadCredentials, pullAttendance, tenantToken } from './attendance.mjs'
import { taskStats } from './tasks.mjs'

export class BoardError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

const fields = Object.keys(buildShareRecords([{}], '')[0])

function publicationTarget() {
  const app = process.env.FEISHU_ATTENDANCE_BITABLE_APP_TOKEN || ''
  const table = process.env.FEISHU_ATTENDANCE_TABLE_ID || ''
  if (!/^[A-Za-z0-9_-]+$/.test(app) || !/^tbl[A-Za-z0-9_-]+$/.test(table)) {
    throw new BoardError('credentials', '请先配置用于发布考勤的专用飞书表格')
  }
  const taskApp = process.env.FEISHU_TASKSTATS_APP_TOKEN || process.env.BITABLE_APP_TOKEN || ''
  if (app === taskApp && table === process.env.FEISHU_TASKSTATS_TABLE_ID) {
    throw new BoardError('target', '考勤发布表与任务台账冲突，请更换发布表')
  }
  return { table, path: `/bitable/v1/apps/${app}/tables/${table}` }
}

function sortedObject(key, value) {
  if (!value || Array.isArray(value) || typeof value !== 'object') return value
  return Object.fromEntries(Object.keys(value).sort().map(field => [field, value[field]]))
}

async function publicationSnapshot(call) {
  const target = publicationTarget()
  const table = await call(target.path)
  if (!table.table?.name) throw new BoardError('target', '无法识别飞书目标表名称')
  const columns = await call(target.path + '/fields?page_size=100')
  const available = new Set((columns.items || []).map(field => field.field_name))
  if (fields.some(name => !available.has(name))) {
    throw new BoardError('target', '目标表缺少考勤发布字段，请使用考勤专用表')
  }
  const page = await call(target.path + '/records?page_size=500')
  const old = (page.items || []).sort((a, b) => String(a.record_id).localeCompare(String(b.record_id)))
  if (page.has_more || (Number.isInteger(page.total) && page.total !== old.length) ||
      old.some(record => !record.record_id) || new Set(old.map(record => record.record_id)).size !== old.length) {
    throw new BoardError('target', '目标表记录超出单批覆盖范围或读取不完整')
  }
  const fingerprint = createHash('sha256').update(JSON.stringify({ path: target.path, title: table.table.name, old }, sortedObject)).digest('hex')
  return { target, title: table.table.name, fingerprint, ids: old.map(record => record.record_id) }
}

export async function publishAttendance(action, data, call) {
  const snapshot = await publicationSnapshot(call)
  if (action === 'publish-preview') {
    return { title: snapshot.title, previous_count: snapshot.ids.length, snapshot: snapshot.fingerprint }
  }
  if (data.snapshot !== snapshot.fingerprint) {
    throw new BoardError('changed', '目标表在确认后已变化，请重新核对发布信息')
  }
  const payload = buildShareRecords(data.rows, data.from + ' ~ ' + data.to)
  let result
  try {
    result = await call(snapshot.target.path + '/records/batch_create', {
      method: 'POST', noRetry: true, body: JSON.stringify({ records: payload.map(fields => ({ fields })) }),
    })
  } catch (error) {
    if (error.feishuCode) throw error
    // A connection error can leave an unacknowledged create. Keep the old records.
    throw new BoardError('uncertain', '飞书未确认新增结果，旧记录已保留。请先核对目标表，避免重复写入。')
  }
  if (result.records?.length !== payload.length || result.records.some(record => !record.record_id)) {
    throw new BoardError('uncertain', '飞书返回的新增记录不完整，旧记录已保留。请先核对目标表。')
  }
  if (snapshot.ids.length) {
    try {
      const removed = await call(snapshot.target.path + '/records/batch_delete', {
        method: 'POST', noRetry: true, body: JSON.stringify({ records: snapshot.ids }),
      })
      const deleted = new Set((removed.records || []).filter(record => record.deleted).map(record => record.record_id))
      if (!snapshot.ids.every(id => deleted.has(id))) throw new BoardError('partial', '飞书未确认全部旧记录已删除')
    } catch {
      throw new BoardError('partial', '新记录已写入，旧记录清理未完全确认。请先到飞书核对，再决定是否重新发布。')
    }
  }
  return { count: result.records.length, title: snapshot.title }
}

export async function dispatch(action, data) {
  if (action === 'task-overview' || action === 'task-person') return taskStats(action, data.params, data.snapshot)
  if (action === 'attendance') return pullAttendance(data.from, data.to, data.roster)
  if (action !== 'publish-preview' && action !== 'publish') throw new BoardError('invalid', '操作无效')
  publicationTarget()
  const keys = loadCredentials()
  if (!keys.appId || !keys.appSecret) throw new BoardError('credentials', '飞书应用凭证尚未配置')
  const token = await tenantToken(keys.appId, keys.appSecret)
  return publishAttendance(action, data, (path, options) => feishu(token, path, options))
}
