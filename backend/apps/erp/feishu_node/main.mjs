import { readFileSync } from 'node:fs'
import { BoardError, dispatch } from './bridge.mjs'

try {
  const data = JSON.parse(readFileSync(0, 'utf8'))
  const result = await dispatch(data.action, data.payload)
  process.stdout.write(JSON.stringify({ ok: true, result }))
} catch (error) {
  const raw = String(error?.feishuCode || error?.code || '')
  const providerCode = /^\d{3,12}$/.test(raw) ? raw : ''
  const message = error instanceof BoardError || raw === 'incomplete' || raw === 'credentials'
    ? error.message
    : error?.denied ? '飞书应用没有访问对应数据的权限'
      : error?.network ? '连接飞书超时或暂时不可用'
        : '飞书接口调用失败' + (providerCode ? '（错误码 ' + providerCode + '）' : '')
  process.stdout.write(JSON.stringify({ ok: false, message,
    code: error instanceof BoardError ? error.code : providerCode || 'provider', denied: !!error?.denied }))
}
