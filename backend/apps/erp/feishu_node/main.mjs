import { readFileSync } from 'node:fs'
import { BoardError, dispatch } from './bridge.mjs'

try {
  const data = JSON.parse(readFileSync(0, 'utf8'))
  const result = await dispatch(data.action, data.payload)
  process.stdout.write(JSON.stringify({ ok: true, result }))
} catch (error) {
  const raw = String(error?.feishuCode || error?.code || '')
  const providerCode = /^\d{3,12}$/.test(raw) ? raw : ''
  const message = error instanceof BoardError || ['incomplete', 'credentials', 'roster'].includes(raw)
    ? error.message
    : error?.denied ? '飞书应用没有访问对应数据的权限'
      : error?.network || ['AbortError', 'TimeoutError'].includes(error?.name) || error?.message === 'fetch failed' ? '服务器连接飞书失败或超时'
        : Number.isInteger(error?.httpStatus) ? '飞书网关响应异常（HTTP ' + error.httpStatus + '）'
        : (error?.stage || '飞书接口调用') + '失败' + (providerCode ? '（飞书错误码 ' + providerCode + '）' : '')
  process.stdout.write(JSON.stringify({ ok: false, message,
    code: error instanceof BoardError || raw === 'credentials' ? error.code : providerCode || 'provider', denied: !!error?.denied }))
}
