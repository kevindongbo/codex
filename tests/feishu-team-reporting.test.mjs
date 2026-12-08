import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { buildMatrix, pullAttendance } from '../backend/apps/erp/feishu_node/attendance.mjs'
import { beijingDay, calendarDays } from '../backend/apps/erp/feishu_node/report_dates.mjs'
import { buildTaskReport, memberOutcome, normalizeTask, taskStats } from '../backend/apps/erp/feishu_node/tasks.mjs'

const at = (day, time = '00:00:00') => Date.parse(`${day}T${time}+08:00`)
const first = { id: 'ou_sample_first', name: '成员甲' }
const second = { id: 'ou_sample_second', name: '成员乙' }
const due = at('2026-12-06', '17:00:00')
const before = at('2026-12-06', '16:00:00')
const after = at('2026-12-06', '18:30:00')
const asOf = at('2026-12-07', '10:00:00')
const taskGuid = '00000000-0000-4000-8000-000000000001'

function taskRecord(id, fields = {}) {
  return {
    record_id: id,
    fields: {
      '任务标题': id,
      '任务完成方式': '会签',
      '自定义分组': '部门任务',
      '创建时间': at('2026-11-30'),
      '截止时间': due,
      '任务完成状态': false,
      '负责人': [first, second],
      ...fields,
    },
  }
}

test('reports task signer counts without treating missing records as unsigned', () => {
  const task = normalizeTask(taskRecord('双人会签'), asOf)
  const summarize = task => Object.values(buildTaskReport([task], { id: first.id }, asOf).groups).flat()[0].signing
  const open = summarize({ ...task, detail: { result: 'read', done: false, mode: 1,
    memberTimes: { [first.id]: before, [second.id]: 0 } } })
  const signed = { id: first.id, name: first.name, state: 'signed', completedAt: before }
  const unsigned = { id: second.id, name: second.name, state: 'unsigned', completedAt: 0 }
  assert.deepEqual(open, { total: 2, signed: 1, unsigned: 1, unknown: 0, members: [signed, unsigned], anyDone: false })

  const mirrored = normalizeTask(taskRecord('台账已签名单', {
    '任务已完成人员': [first, { id: 'removed', name: '已移除成员' }],
  }), asOf)
  assert.deepEqual(summarize(mirrored).members, [{ ...signed, completedAt: 0 }, unsigned])

  const restricted = { ...task, detail: { result: 'restricted', code: 1470403 } }
  const hidden = summarize(restricted)
  assert.equal(hidden.total, 2)
  assert.equal(hidden.unknown, 2)
  assert.equal(hidden.unsigned, 0)
  assert.deepEqual(buildTaskReport([restricted], {}, asOf).overdueMissing.tasks[0].signing, hidden)

  const any = summarize({ ...task, mode: '或签', done: true, completedAt: after, finishers: [first] })
  assert.equal(any.anyDone, true)
  assert.deepEqual(any.members.map(member => [member.state, member.completedAt]), [['signed', 0], ['unknown', 0]])

  const reopened = summarize({ ...task, done: true, completedAt: after, finishers: [first], finishersReported: true,
    detail: { result: 'read', done: false, completedAt: 0, mode: 1, memberTimes: {} } })
  assert.equal(reopened.signed, 0)
  assert.equal(reopened.unknown, 2)
})

test('team lateness and personal delivery use separate evidence within the deadline range', () => {
  const late = normalizeTask(taskRecord('会签逾期完成', { '任务完成状态': true, '完成时间': after }), asOf)
  late.detail = { memberTimes: { [first.id]: before, [second.id]: after } }
  const open = normalizeTask(taskRecord('会签仍未完成', {
    '任务已完成人员': [{ ...first, completed_at: before }],
  }), asOf)
  const untimed = normalizeTask(taskRecord('历史缺个人完工时刻', { '任务完成状态': true, '完成时间': after }), asOf)
  const future = normalizeTask(taskRecord('下一期任务', { '截止时间': at('2026-12-08') }), asOf)
  const noDue = normalizeTask(taskRecord('无截止事项', {
    '创建时间': asOf, '截止时间': null, '任务完成状态': true, '完成时间': asOf, '负责人': [first],
  }), asOf)
  const scope = { from: '2026-12-01', to: '2026-12-07', group: '部门任务' }
  const all = [late, open, untimed, future, noDue]
  const report = buildTaskReport(all, scope, asOf)
  assert.equal(report.company.total, 4)
  assert.equal(report.company.lateDone, 2)
  assert.deepEqual(report.overdueMissing.tasks[0].missing, [{ id: second.id, name: second.name }])
  const a = report.people.find(person => person.id === first.id)
  const b = report.people.find(person => person.id === second.id)
  assert.deepEqual([a.onTime, a.lateDone, a.overdueOpen, a.done, a.overdueRate], [2, 0, 0, 4, 0])
  assert.deepEqual([b.onTime, b.lateDone, b.overdueOpen, b.done, b.overdueRate], [0, 1, 1, 2, 100])
  const person = buildTaskReport(all, { ...scope, id: second.id }, asOf)
  assert.deepEqual(person.person, b)
  assert.equal(person.groups.lateDone[0].title, '会签逾期完成')
  assert.equal(person.groups.lateDone[0].deadline, due)
  assert.equal(person.groups.lateDone[0].completedAt, after)
  assert.equal(person.groups.lateDone[0].delayMs, 90 * 60000)
  assert.equal(person.groups.overdueOpen[0].completedAt, 0)
  assert.equal(person.groups.completed[0].completedAt, 0)
  assert.equal(person.groups.lateDone[0].missing, undefined)
  assert.equal(person.groups.lateDone[0].assignees, undefined)
  assert.equal(report.daily.find(day => day.date === '2026-12-06').due, 3)

  const teamStillOpen = { ...open, detail: { memberTimes: { [first.id]: after } } }
  const simultaneous = buildTaskReport([teamStillOpen], scope, asOf)
  assert.equal(simultaneous.company.overdueOpen, 1)
  assert.equal(simultaneous.people.find(person => person.id === first.id).lateDone, 1)
  assert.equal(simultaneous.people.find(person => person.id === second.id).overdueOpen, 1)
  assert.equal(simultaneous.people.find(person => person.id === first.id).overdue, 1)
  const stillOpen = buildTaskReport([teamStillOpen], { ...scope, id: second.id }, asOf)
  assert.equal(stillOpen.person.overdue, 1)
  assert.equal(stillOpen.person.incomplete, 1)
  assert.equal(stillOpen.groups.overdueOpen[0].completedAt, 0)
  assert.equal(stillOpen.daily.find(day => day.date === '2026-12-06').overdue, 1)
  const afterClick = buildTaskReport([late], { ...scope, id: second.id }, asOf)
  assert.equal(afterClick.person.overdue, 1)
  assert.equal(afterClick.person.incomplete, 0)
  assert.equal(afterClick.groups.lateDone[0].completedAt, after)
})

test('all-day deadlines use Beijing day end and or-sign applies the same deadline to every assignee', () => {
  assert.equal(beijingDay(Date.parse('2026-12-06T16:00:00Z')), '2026-12-07')
  assert.deepEqual(calendarDays('2026-12-05', '2026-12-07'), ['2026-12-05', '2026-12-06', '2026-12-07'])
  const allDay = normalizeTask(taskRecord('全天', {
    '截止时间': Date.parse('2026-12-06T00:00:00Z'),
    '是否全天': true,
    '任务完成状态': true,
    '完成时间': at('2026-12-06', '23:59:59'),
    '负责人': [first],
  }), asOf)
  assert.equal(memberOutcome(allDay, first.id, asOf).status, 'onTime')
  const soloLate = { ...allDay, completedAt: at('2026-12-07'), ledgerTimes: { [first.id]: 0 } }
  assert.equal(memberOutcome(soloLate, first.id, asOf).status, 'lateDone')
  assert.equal(memberOutcome({ ...soloLate, done: false, completedAt: 0 }, first.id, asOf).status, 'overdueOpen')
  assert.equal(memberOutcome({ ...allDay, completedAt: at('2026-12-07') }, first.id, asOf).status, 'lateDone')
  assert.equal(memberOutcome({ ...allDay, allDay: false }, first.id, asOf).status, 'lateDone')

  const shared = normalizeTask(taskRecord('或签', { '任务完成方式': '或签' }), asOf)
  const open = buildTaskReport([shared], {}, asOf)
  assert.equal(open.company.overdueOpen, 1)
  assert.equal(open.people.length, 2)
  assert.ok(open.people.every(person => person.overdue === 1 && person.overdueOpen === 1))
  const closed = { ...shared, done: true, completedAt: after, finishers: [second] }
  assert.equal(memberOutcome(closed, first.id, asOf).status, 'lateDone')
  assert.equal(memberOutcome(closed, second.id, asOf).status, 'lateDone')
  assert.equal(memberOutcome({ ...closed, finishers: [] }, second.id, asOf).evidence, 'shared')
  const teamOnTime = buildTaskReport([{ ...closed, completedAt: before }], {}, asOf)
  assert.equal(teamOnTime.company.onTime, 1)
  assert.ok(teamOnTime.people.every(person => person.onTime === 1 && person.overdue === 0))
})

test('member ledger times include explicit uncompleted members and ignore unrelated or contradictory rows', () => {
  const task = normalizeTask(taskRecord('会签新记录', {
    '任务链接': 'https://applink.feishu.cn/client/todo/detail?guid=' + taskGuid,
    '个人完成记录': JSON.stringify([
      { open_id: first.id, completed_at: String(before) },
      { open_id: second.id, completed_at: '0' },
      { id: 'unrelated', completed_at: after },
    ]),
    '任务完成状态': true,
    '完成时间': after,
  }), asOf)
  assert.equal(task.guid, taskGuid)
  assert.equal(task.ledgerTimes.unrelated, undefined)
  assert.equal(memberOutcome(task, first.id, asOf).status, 'onTime')
  const pastDue = buildTaskReport([task], { id: second.id }, asOf)
  assert.equal(pastDue.person.overdue, 1)
  assert.equal(pastDue.groups.overdueOpen[0].completedAt, 0)
  const conflicting = normalizeTask(taskRecord('冲突记录', {
    '个人完成记录': JSON.stringify([
      { id: first.id, completed_at: before }, { id: first.id, completed_at: after },
    ]),
  }), asOf)
  assert.equal(conflicting.ledgerTimes[first.id], undefined)
})

function withSyntheticEnv(t, names) {
  const previous = Object.fromEntries(names.map(name => [name, process.env[name]]))
  for (const name of names) process.env[name] = 'fixture-only'
  t.after(() => {
    for (const name of names) {
      if (previous[name] === undefined) delete process.env[name]
      else process.env[name] = previous[name]
    }
  })
}

test('task overview and filters load before native detail requests and share the ledger', async t => {
  withSyntheticEnv(t, ['FEISHU_APP_ID', 'FEISHU_APP_SECRET', 'FEISHU_TASKSTATS_APP_TOKEN', 'FEISHU_TASKSTATS_TABLE_ID'])
  const stamp = Date.now()
  t.mock.method(Date, 'now', () => stamp)
  const justDue = stamp + 2000
  const deniedGuid = taskGuid.replace(/1$/, '2')
  const completed = taskRecord('完成于不同时间', {
    '任务 ID': taskGuid, '任务完成状态': true, '完成时间': after,
  })
  const restricted = taskRecord('无权读取个人完工证据', {
    '任务 ID': deniedGuid, '任务完成状态': true, '完成时间': after,
  })
  const notYetDue = taskRecord('即将到期', { '截止时间': justDue, '负责人': [second] })
  const requests = []
  t.mock.method(globalThis, 'fetch', async (value) => {
    const url = new URL(value)
    requests.push(url.pathname)
    if (url.pathname.includes('/auth/')) return Response.json({ code: 0, tenant_access_token: 'fixture' })
    if (url.pathname.endsWith('/records')) {
      assert.equal(url.searchParams.get('user_id_type'), 'open_id')
      return Response.json({ code: 0, data: { items: [completed, restricted, notYetDue] } })
    }
    if (url.pathname.endsWith('/task/v2/tasklists')) return Response.json({ code: 0, data: { items: [] } })
    if (url.pathname.endsWith('/' + deniedGuid)) return Response.json({ code: 1470403 }, { status: 403 })
    assert.ok(url.pathname.endsWith('/task/v2/tasks/' + taskGuid))
    assert.equal(url.searchParams.get('user_id_type'), 'open_id')
    return Response.json({ code: 0, data: { task: {
      due: { timestamp: String(due), is_all_day: false }, completed_at: String(after), mode: 1,
      assignee_related: [
        { id: first.id, completed_at: String(before) }, { id: second.id, completed_at: String(after) },
        { id: 'unrelated-fixture', completed_at: String(after) },
      ],
    } } })
  })
  const initial = await taskStats('task-overview', { fresh: '1' })
  assert.equal(requests.length, 3)
  assert.equal(initial.body.people.find(person => person.id === second.id).completed, 2)
  assert.equal(initial.body.evidence.more, true)
  const filtered = await taskStats('task-overview', { group: '部门任务' }, initial.snapshot)
  assert.equal(filtered.body.company.total, 3)
  assert.equal(requests.length, 3)
  const result = await taskStats('task-overview', { evidence: '1' }, initial.snapshot)
  assert.equal(result.body.evidence.taskAccessRejected, 1)
  assert.equal(result.body.people.find(person => person.id === second.id).lateDone, 1)
  assert.equal(result.body.people.find(person => person.id === second.id).done, 2)
  assert.equal(result.snapshot.tasks[0].detail.memberTimes['unrelated-fixture'], undefined)
  assert.equal(result.body.people.find(person => person.id === second.id).open, 1)
  const count = requests.length
  Date.now.mock.mockImplementation(() => stamp + 3000)
  const { asOf: sentAt, readAt } = result.body.source
  const detail = await taskStats('task-person', { id: second.id, as_of: sentAt, read_at: readAt }, result.snapshot)
  assert.equal(requests.length, count)
  assert.equal(detail.body.groups.open.length, 1)
  assert.equal(detail.body.groups.lateDone.length, 1)
  assert.equal(detail.body.groups.completed.length, 1)
  const updated = await taskStats('task-overview', {}, result.snapshot)
  assert.equal(updated.body.people.find(person => person.id === second.id).overdueOpen, 1)
  assert.equal(requests.length, count)
})

test('a newer authorized native record reconciles member clicks while the copied ledger lags', async t => {
  withSyntheticEnv(t, ['FEISHU_APP_ID', 'FEISHU_APP_SECRET', 'FEISHU_TASKSTATS_APP_TOKEN', 'FEISHU_TASKSTATS_TABLE_ID'])
  t.mock.method(globalThis, 'fetch', async input => {
    const path = new URL(input).pathname
    if (path.includes('/auth/')) return Response.json({ code: 0, tenant_access_token: 'fixture' })
    if (path.endsWith('/records')) return Response.json({ code: 0, data: { items: [taskRecord('镜像未更新', {
      '任务 GUID': taskGuid, '更新时间': before, '任务已完成人员': [first],
    })] } })
    if (path.endsWith('/task/v2/tasklists')) return Response.json({ code: 1470403 }, { status: 403 })
    assert.ok(path.endsWith('/' + taskGuid))
    return Response.json({ code: 0, data: { task: {
      guid: taskGuid, mode: 1, due: { timestamp: String(due), is_all_day: false },
      completed_at: String(after), updated_at: String(after),
      members: [first, second].map(person => ({ ...person, role: 'assignee' })),
      assignee_related: [{ id: first.id, completed_at: String(before) }, { id: second.id, completed_at: String(after) }],
    } } })
  })
  const firstRead = await taskStats('task-overview', {})
  assert.equal(firstRead.body.company.done, 0)
  const synced = await taskStats('task-person', { id: first.id, evidence: '1' }, firstRead.snapshot)
  assert.equal(synced.body.person.onTime, 1)
  assert.equal(synced.body.groups.onTime[0].completedAt, before)
  const latePerson = await taskStats('task-person', { id: second.id }, synced.snapshot)
  assert.equal(latePerson.body.person.overdue, 1)
  assert.equal(latePerson.body.groups.lateDone[0].completedAt, after)
})

const listGuid = 'abcdef00-0000-4000-8000-000000000001'
const nativeDeadline = at('2026-12-08', '01:00:00')
const nativeTitle = '新建的双人测试任务'
const nativeMembers = [first, second].map(person => ({ ...person, type: 'user', role: 'assignee' }))
const openNativeTask = {
  guid: taskGuid, summary: nativeTitle, completed_at: '0',
  due: { timestamp: String(nativeDeadline), is_all_day: false },
  members: [...nativeMembers, { id: 'cli_fixture', type: 'app', role: 'assignee' }],
}
const feishuPage = data => Response.json({ code: 0, data })

test('multiple completed tasks keep their own member times when the mirror deadline differs', async t => {
  withSyntheticEnv(t, ['FEISHU_APP_ID', 'FEISHU_APP_SECRET', 'FEISHU_TASKSTATS_APP_TOKEN', 'FEISHU_TASKSTATS_TABLE_ID'])
  t.mock.method(Date, 'now', () => asOf)
  const secondGuid = taskGuid.replace(/1$/, '2')
  const differentCompletionGuid = taskGuid.replace(/1$/, '3')
  const changedRosterGuid = taskGuid.replace(/1$/, '4')
  const ids = [taskGuid, secondGuid, differentCompletionGuid, changedRosterGuid]
  const earlierByTask = new Map([[taskGuid, before], [secondGuid, before + 60_000]])
  t.mock.method(globalThis, 'fetch', async input => {
    const path = new URL(input).pathname
    if (path.includes('/auth/')) return Response.json({ code: 0, tenant_access_token: 'fixture' })
    if (path.endsWith('/records')) return feishuPage({ items: ids.map(id => taskRecord(id, {
      '任务 GUID': id, '任务完成状态': true, '完成时间': after, '更新时间': after + 60_000,
    })) })
    if (path.endsWith('/tasklists')) return feishuPage({ items: [] })
    const guid = path.split('/').at(-1)
    assert.ok(ids.includes(guid))
    return feishuPage({ task: {
      guid, mode: 1, due: { timestamp: String(due - 2 * 60 * 60_000), is_all_day: false },
      updated_at: String(after), completed_at: String(guid === differentCompletionGuid ? after - 10_000 : after),
      members: guid === changedRosterGuid ? [nativeMembers[0]] : nativeMembers,
      assignee_related: [
        { id: first.id, completed_at: String(earlierByTask.get(guid) || before) },
        { id: second.id, completed_at: String(after) },
      ],
    } })
  })
  const result = await taskStats('task-person', { id: first.id, evidence: '1' })
  assert.equal(result.body.person.onTime, 2)
  assert.deepEqual(result.body.groups.onTime.map(row => row.completedAt).sort(), [before, before + 60_000])
  assert.ok(result.body.groups.onTime.every(row => row.deadline === due))
  assert.equal(result.body.groups.completed.length, 2)
  const other = await taskStats('task-person', { id: second.id }, result.snapshot)
  assert.equal(other.body.person.lateDone, 2)
  assert.ok(other.body.groups.lateDone.every(row => row.completedAt === after))
})

test('manual refresh finds a new native task before the Base row exists and deduplicates it when the row arrives', async t => {
  withSyntheticEnv(t, ['FEISHU_APP_ID', 'FEISHU_APP_SECRET', 'FEISHU_TASKSTATS_APP_TOKEN', 'FEISHU_TASKSTATS_TABLE_ID'])
  t.mock.method(Date, 'now', () => at('2026-12-08', '00:24:00'))
  let inList = false
  let inLedger = false
  const requests = []
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input)
    const path = url.pathname
    requests.push(path)
    if (path.includes('/auth/')) return Response.json({ code: 0, tenant_access_token: 'fixture' })
    if (path.endsWith('/records')) return feishuPage({ items: inLedger ? [taskRecord('旧行标识', {
      '任务 GUID': taskGuid.toUpperCase(), '任务标题': nativeTitle, '截止时间': nativeDeadline,
      '更新时间': at('2026-12-08', '00:22:00'), '自定义分组': '单个成员任务',
    })] : [] })
    if (path.endsWith('/tasklists')) return feishuPage(url.searchParams.get('page_token') === 'next-list'
      ? { items: [{ guid: listGuid, name: '项目工作清单' }] }
      : { items: [], has_more: true, page_token: 'next-list' })
    if (path.endsWith('/' + listGuid + '/tasks')) return feishuPage(url.searchParams.get('page_token') === 'next-task'
      ? { items: inList ? [openNativeTask] : [] }
      : { items: [], has_more: true, page_token: 'next-task' })
    assert.ok(path.endsWith('/task/v2/tasks/' + taskGuid))
    return feishuPage({ task: { ...openNativeTask, created_at: String(at('2026-12-08', '00:19:00')), mode: 1 } })
  })
  const range = { from: '2026-12-01', to: '2026-12-08' }
  const empty = await taskStats('task-overview', range)
  assert.equal(empty.body.company.total, 0)
  assert.equal(empty.body.source.native.state, 'ready')
  inList = true
  // A fresh report must ask the worklist again even if the old snapshot is only milliseconds old.
  const fresh = await taskStats('task-overview', { ...range, fresh: '1' }, empty.snapshot)
  assert.equal(fresh.body.company.total, 1)
  assert.equal(fresh.body.source.lastSyncedAt, 0)
  assert.deepEqual(fresh.body.taskGroups, ['项目工作清单'])
  assert.deepEqual(fresh.body.people.map(person => person.incomplete), [1, 1])
  assert.equal(fresh.body.daily.at(-1).date, '2026-12-08')
  assert.equal(fresh.body.daily.at(-1).due, 1)
  const callsBeforeDetails = requests.length
  for (const person of [first, second]) {
    const detail = await taskStats('task-person', {
      ...range, id: person.id, read_at: fresh.body.source.readAt, as_of: fresh.body.source.asOf,
    }, fresh.snapshot)
    const item = detail.body.groups.open[0]
    assert.equal(item.title, nativeTitle)
    assert.equal(item.deadline, nativeDeadline)
    assert.equal(item.allDay, false)
    assert.match(item.link, /\?guid=/)
  }
  assert.equal(requests.length, callsBeforeDetails)
  const enriched = await taskStats('task-person', { ...range, id: first.id, evidence: '1' }, fresh.snapshot)
  assert.equal(enriched.body.groups.open[0].mode, '会签')
  inLedger = true
  const caughtUp = await taskStats('task-overview', { ...range, fresh: '1' }, enriched.snapshot)
  assert.equal(caughtUp.body.company.total, 1)
  assert.deepEqual(caughtUp.body.people.map(person => person.total), [1, 1])
  assert.deepEqual(caughtUp.body.taskGroups, ['单个成员任务'])
})

test('temporary native-list failure can reuse a recent read, while lost permission drops native-only data', async t => {
  withSyntheticEnv(t, ['FEISHU_APP_ID', 'FEISHU_APP_SECRET', 'FEISHU_TASKSTATS_APP_TOKEN', 'FEISHU_TASKSTATS_TABLE_ID'])
  let reportTime = at('2026-12-08', '00:50:00')
  t.mock.method(Date, 'now', () => reportTime)
  let state = 'ok'
  t.mock.method(globalThis, 'fetch', async input => {
    const path = new URL(input).pathname
    if (path.includes('/auth/')) return Response.json({ code: 0, tenant_access_token: 'fixture' })
    if (path.endsWith('/records')) return feishuPage({ items: [] })
    if (path.endsWith('/tasklists')) return feishuPage({ items: [{ guid: listGuid }] })
    assert.ok(path.endsWith('/' + listGuid + '/tasks'))
    if (state === 'temporary') return Response.json({ code: 1470500 }, { status: 500 })
    if (state === 'revoked') return Response.json({ code: 1470403 }, { status: 403 })
    return feishuPage({ items: [openNativeTask] })
  })
  const range = { from: '2026-12-08', to: '2026-12-08', fresh: '1' }
  const ready = await taskStats('task-overview', range)
  assert.equal(ready.body.company.total, 1)
  state = 'temporary'
  reportTime += 1000
  const stale = await taskStats('task-overview', range, ready.snapshot)
  assert.equal(stale.body.source.native.cached, 1)
  assert.equal(stale.body.source.native.readAt, ready.body.source.native.readAt)
  assert.equal(stale.body.company.total, 1)
  state = 'revoked'
  const blocked = await taskStats('task-overview', range, stale.snapshot)
  assert.equal(blocked.body.source.native.state, 'restricted')
  assert.equal(blocked.body.company.total, 0)
})

test('a ledger failure retries once and leaves new authorized worklist tasks visible in the personal report', async t => {
  withSyntheticEnv(t, ['FEISHU_APP_ID', 'FEISHU_APP_SECRET', 'FEISHU_TASKSTATS_APP_TOKEN', 'FEISHU_TASKSTATS_TABLE_ID'])
  t.mock.method(Date, 'now', () => nativeDeadline - 10_000)
  let attempts = 0
  t.mock.method(globalThis, 'fetch', async input => {
    const path = new URL(input).pathname
    if (path.includes('/auth/')) return Response.json({ code: 0, tenant_access_token: 'fixture' })
    if (path.endsWith('/records')) {
      attempts++
      throw new TypeError('fetch failed')
    }
    if (path.endsWith('/tasklists')) return feishuPage({ items: [{ guid: listGuid }] })
    assert.ok(path.endsWith('/' + listGuid + '/tasks'))
    return feishuPage({ items: [openNativeTask] })
  })
  const result = await taskStats('task-person', { id: first.id, from: '2026-12-08', to: '2026-12-08' })
  assert.equal(attempts, 2)
  assert.equal(result.body.source.ledger.state, 'unavailable')
  assert.equal(result.body.source.ledger.reason, 'connection')
  assert.equal(result.body.source.native.state, 'ready')
  assert.equal(result.body.groups.open[0].title, nativeTitle)
})

test('only ledger requests wait longer for slow Feishu responses and identify timeouts in cached reports', async t => {
  withSyntheticEnv(t, ['FEISHU_APP_ID', 'FEISHU_APP_SECRET', 'FEISHU_TASKSTATS_APP_TOKEN', 'FEISHU_TASKSTATS_TABLE_ID'])
  let now = nativeDeadline - 10_000
  let timedOut = false
  const budgets = new Map()
  t.mock.method(Date, 'now', () => now)
  t.mock.method(AbortSignal, 'timeout', timeout => {
    const signal = new AbortController().signal
    budgets.set(signal, timeout)
    return signal
  })
  t.mock.method(globalThis, 'fetch', async (input, { signal }) => {
    const path = new URL(input).pathname
    if (path.endsWith('/records')) {
      assert.equal(budgets.get(signal), 5500)
      now += 3380
      if (timedOut) return Response.json({ code: 1255040 }, { status: 504 })
      return feishuPage({ items: [taskRecord('台账任务', { '截止时间': nativeDeadline })] })
    }
    assert.equal(budgets.get(signal), 2750)
    if (path.includes('/auth/')) return Response.json({ code: 0, tenant_access_token: 'fixture' })
    assert.ok(path.endsWith('/tasklists'))
    return feishuPage({ items: [] })
  })
  const initial = await taskStats('task-overview', {})
  assert.equal(initial.body.source.ledger.state, 'ready')
  assert.equal(initial.body.company.total, 1)
  timedOut = true
  const fallback = await taskStats('task-overview', { fresh: '1' }, initial.snapshot)
  assert.equal(fallback.body.source.ledger.state, 'cached')
  assert.equal(fallback.body.source.ledger.reason, 'timeout')
  assert.equal(fallback.body.source.ledger.code, '1255040')
  assert.equal(fallback.body.company.total, 1)
})

test('temporary app auth failures retain recent results without creating new overdue tasks', async t => {
  withSyntheticEnv(t, ['FEISHU_APP_ID', 'FEISHU_APP_SECRET', 'FEISHU_TASKSTATS_APP_TOKEN', 'FEISHU_TASKSTATS_TABLE_ID'])
  let now = nativeDeadline - 10_000
  t.mock.method(Date, 'now', () => now)
  let auth = 'ok'
  let attempts = 0
  t.mock.method(globalThis, 'fetch', async input => {
    const path = new URL(input).pathname
    if (path.includes('/auth/')) {
      attempts++
      if (auth === 'temporary') return Response.json({ code: 1470500 }, { status: 503 })
      if (auth === 'revoked') return Response.json({ code: 10003 })
      return Response.json({ code: 0, tenant_access_token: 'fixture' })
    }
    if (path.endsWith('/records')) return feishuPage({ items: [taskRecord('台账历史记录', {
      '截止时间': nativeDeadline, '负责人': [first],
    })] })
    if (path.endsWith('/tasklists')) return feishuPage({ items: [{ guid: listGuid }] })
    assert.ok(path.endsWith('/' + listGuid + '/tasks'))
    return feishuPage({ items: [openNativeTask] })
  })
  const params = { id: first.id, fresh: '1' }
  const initial = await taskStats('task-person', params)
  assert.equal(initial.body.person.incomplete, 2)
  auth = 'temporary'
  now += 20_000
  const stale = await taskStats('task-person', params, initial.snapshot)
  assert.equal(attempts, 3)
  assert.equal(stale.body.source.auth.reason, 'connection')
  assert.equal(stale.body.source.ledger.state, 'cached')
  assert.equal(stale.body.source.native.cached, 1)
  assert.equal(stale.body.source.ledger.readAt, initial.body.source.ledger.readAt)
  assert.equal(stale.body.person.overdueOpen, 0)
  assert.equal(stale.body.groups.open.length, 2)
  now += 15 * 60_000
  const expired = await taskStats('task-person', params, stale.snapshot)
  assert.equal(expired.status, 502)
  assert.equal(expired.body.person, undefined)
  auth = 'revoked'
  now = nativeDeadline + 30_000
  const revoked = await taskStats('task-person', params, stale.snapshot)
  assert.equal(revoked.status, 403)
  assert.equal(revoked.body.person, undefined)
  assert.equal(revoked.snapshot.tasks.length, 0)
})

test('reopening an old personal report URL reads newly visible tasks after the snapshot expires', async t => {
  withSyntheticEnv(t, ['FEISHU_APP_ID', 'FEISHU_APP_SECRET', 'FEISHU_TASKSTATS_APP_TOKEN', 'FEISHU_TASKSTATS_TABLE_ID'])
  let now = nativeDeadline - 70_000
  const firstRead = now
  t.mock.method(Date, 'now', () => now)
  t.mock.method(globalThis, 'fetch', async input => {
    const path = new URL(input).pathname
    if (path.includes('/auth/')) return Response.json({ code: 0, tenant_access_token: 'fixture' })
    if (path.endsWith('/records')) return feishuPage({ items: [] })
    if (path.endsWith('/tasklists')) return feishuPage({ items: [{ guid: listGuid }] })
    assert.ok(path.endsWith('/' + listGuid + '/tasks'))
    return feishuPage({ items: now > firstRead ? [openNativeTask] : [] })
  })
  const initial = await taskStats('task-overview', {})
  assert.equal(initial.body.company.total, 0)
  now += 61_000
  const later = await taskStats('task-person', {
    id: second.id, read_at: initial.body.source.readAt, as_of: initial.body.source.asOf,
  }, initial.snapshot)
  assert.equal(later.body.groups.open[0].title, nativeTitle)
  assert.equal(later.body.source.readAt, now)
})

test('a completed task with partial assignee data is rechecked and attributed by actual member timestamps', async t => {
  withSyntheticEnv(t, ['FEISHU_APP_ID', 'FEISHU_APP_SECRET', 'FEISHU_TASKSTATS_APP_TOKEN', 'FEISHU_TASKSTATS_TABLE_ID'])
  let now = asOf
  t.mock.method(Date, 'now', () => now)
  let details = 0
  const task = { ...openNativeTask, due: { timestamp: String(due), is_all_day: false },
    mode: 1, completed_at: String(after) }
  t.mock.method(globalThis, 'fetch', async input => {
    const path = new URL(input).pathname
    if (path.includes('/auth/')) return Response.json({ code: 0, tenant_access_token: 'fixture' })
    if (path.endsWith('/records')) return feishuPage({ items: [] })
    if (path.endsWith('/tasklists')) return feishuPage({ items: [{ guid: listGuid }] })
    if (path.endsWith('/' + listGuid + '/tasks')) return feishuPage({ items: [task] })
    assert.ok(path.endsWith('/task/v2/tasks/' + taskGuid))
    details++
    return feishuPage({ task: {
      ...task, assignee_related: [
        { id: first.id, completed_at: String(before) },
        ...(details > 1 ? [{ id: second.id, completed_at: String(after) }] : []),
      ],
    } })
  })
  const params = { id: second.id, evidence: '1' }
  const partial = await taskStats('task-person', params)
  assert.equal(partial.body.groups.completed[0].completedAt, 0)
  assert.equal(partial.body.evidence.more, false)
  now += 60_000
  const requested = await taskStats('task-person', { ...params, fresh: '1' }, partial.snapshot)
  assert.equal(details, 2)
  assert.equal(requested.body.groups.lateDone[0].completedAt, after)
  const otherMember = await taskStats('task-person', { id: first.id }, requested.snapshot)
  assert.equal(otherMember.body.groups.onTime[0].completedAt, before)

  const oldOpen = normalizeTask(taskRecord('截止前读取到整项未完成'), before)
  const laterCompletion = { ...oldOpen, detail: { done: true, completedAt: after } }
  assert.equal(memberOutcome(laterCompletion, first.id, now).status, 'completed')
})

const people = new Map([['fixture', { name: '示例员工', department: '示例部门' }]])
const seconds = (date, time) => at(date, time + ':00') / 1000
function shift(date, start, end, { outDate = date, checkIn = 'Normal', checkOut = 'Normal', punches = true } = {}) {
  return {
    check_in_shift_time: seconds(date, start), check_out_shift_time: seconds(outDate, end),
    check_in_result: checkIn, check_out_result: checkOut,
    ...(punches ? {
      check_in_record: { check_time: seconds(date, start) }, check_out_record: { check_time: seconds(outDate, end) },
    } : {}),
  }
}
const taskDay = (date, records) => ({ day: Number(date.replaceAll('-', '')), user_id: 'fixture', records })
const frontend = readFileSync(new URL('../feishu-team-attendance.js', import.meta.url), 'utf8')

function attendanceModel(built, ruleOverrides = {}) {
  const scope = { window: { DongboFeishuTeam: { beijingCalendarDate: () => new Date(2026, 11, 7) } } }
  runInNewContext(frontend, scope)
  return scope.__attendanceBoard.buildModel(built.matrix, {
    today: '2026-12-07', pulledAt: new Date(asOf).toISOString(), liveFacts: built.facts, ...ruleOverrides,
  })
}

test('attendance shows the requested days when Feishu only returns through the 5th', () => {
  const built = buildMatrix([
    taskDay('2026-12-04', [shift('2026-12-04', '09:00', '12:00'), shift('2026-12-04', '14:00', '18:00')]),
    taskDay('2026-12-05', [{ check_in_result: 'NoNeedCheck', check_out_result: 'NoNeedCheck' }]),
    taskDay('2026-12-06', [{ check_in_result: 'None', check_out_result: 'None' }]),
  ], { people, from: '2026-12-04', to: '2026-12-07' })
  assert.equal(built.meta.lastReturnedDay, '2026-12-05')
  assert.deepEqual(built.meta.missingResultDays, ['2026-12-06', '2026-12-07'])
  const model = attendanceModel(built)
  const person = model.people[0]
  assert.equal(person.actualHours, 7)
  assert.equal(person.absenceDays, 0)
  assert.equal(person.accountableDays, 1)
  assert.equal(person.rate, 1)
  assert.deepEqual(Array.from(person.days, day => [day.date, day.coverage]), [
    ['2026-12-04', 'reported'], ['2026-12-05', 'reported'], ['2026-12-06', 'unreported'], ['2026-12-07', 'live'],
  ])
})

test('attendance accounts for cross-night shifts and deduplicates overlapping multi-day approvals', () => {
  const leave = { id: 'fixture-leave', name: '年假', start: '2026-12-02 17:00:00', end: '2026-12-04 12:00:00' }
  const trip = { id: 'fixture-trip', start: '2026-12-04 13:00:00', end: '2026-12-05 23:00:00' }
  const weekday = '2026-12-04'
  const built = buildMatrix([
    taskDay('2026-12-03', [shift('2026-12-03', '09:00', '18:00', { checkIn: 'Lack', checkOut: 'Lack', punches: false })]),
    taskDay(weekday, [shift(weekday, '09:00', '12:00', { checkIn: 'Lack', checkOut: 'Lack', punches: false }),
      shift(weekday, '14:00', '18:00')]),
    taskDay('2026-12-05', [shift('2026-12-05', '18:00', '01:30', { outDate: '2026-12-06' })]),
  ], {
    people, from: '2026-12-03', to: '2026-12-05',
    approvals: new Map([['fixture|20261203', { leaves: [leave] }], ['fixture|20261204', { leaves: [leave], trips: [trip] }]]),
  })
  const person = attendanceModel(built).people[0]
  assert.equal(person.days[0].leaveDays, 1)
  assert.equal(person.days[0].kind, 'leave')
  assert.equal(person.days[1].leaveDays, 3 / 7)
  assert.equal(person.days[1].hours, 4)
  assert.equal(person.days[2].hours, 7)
  assert.equal(person.days[2].crossDay, true)
  assert.equal(person.days[2].accountableDays, 0)
  assert.equal(person.actualHours, 11)
  assert.equal(person.rate, 1)
})

test('today shows actual punches immediately and only a closed scheduled day can become absent', () => {
  const sunday = shift('2026-12-06', '14:00', '23:18')
  const monday = shift('2026-12-07', '09:00', '18:00', { checkOut: 'Todo' })
  delete monday.check_out_record
  const peopleDirectory = new Map([...people, ['noPunch', { name: '未打卡样例', department: '' }]])
  const empty = (day) => shift(day, '09:00', '18:00', { checkIn: 'Todo', checkOut: 'Todo', punches: false })
  const built = buildMatrix([
    taskDay('2026-12-04', [empty('2026-12-04')]),
    taskDay('2026-12-06', [sunday, { check_out_result: 'Todo' }]),
    taskDay('2026-12-07', [monday]),
    { day: 20261207, user_id: 'noPunch', records: [empty('2026-12-07')] },
  ], { people: peopleDirectory, from: '2026-12-04', to: '2026-12-07' })
  const model = attendanceModel(built)
  const [recorded, notClocked] = model.people
  assert.equal(recorded.days[2].coverage, 'reported')
  assert.equal(recorded.days[2].hours, 9.3)
  assert.equal(recorded.days[2].tokens.some(token => token.kind === 'notClocked'), false)
  assert.equal(recorded.days[3].punches[0].time, '09:00')
  assert.equal(recorded.days[3].tokens.every(token => token.kind === 'normal'), true)
  assert.equal(recorded.absenceDays, 1)
  assert.equal(notClocked.days[3].coverage, 'live')
  assert.equal(notClocked.days[3].tokens.length, 0)
  assert.equal(notClocked.absenceDays, 0)
  assert.equal(model.daily.at(-1).clocked, 1)
})

test('attendance asks Feishu through today and excludes unauthorized response users', async t => {
  withSyntheticEnv(t, ['FEISHU_APP_ID', 'FEISHU_APP_SECRET'])
  const payloads = []
  let directoryCalls = 0
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const path = new URL(url).pathname
    if (path.includes('/auth/')) return Response.json({ code: 0, tenant_access_token: 'fixture' })
    let data = {}
    if (path.includes('/contact/')) directoryCalls++
    if (path.endsWith('/scopes')) data = { user_ids: ['ou_fixture', 'ou_outside'], has_more: false }
    if (path.endsWith('/users/batch')) data = { items: [
      { open_id: 'ou_fixture', user_id: 'fixture', name: '示例员工' },
      { open_id: 'ou_outside', user_id: 'outside', name: '无考勤权限' },
    ] }
    if (path.includes('/attendance/')) {
      const body = JSON.parse(options.body)
      payloads.push({ path, ...body })
      if (path.includes('/user_tasks/')) data = {
        unauthorized_user_ids: ['outside'],
        user_task_results: [taskDay('2026-12-05', [{ check_in_result: 'NoNeedCheck' }])],
      }
    }
    return Response.json({ code: 0, data })
  })
  const result = await pullAttendance('2026-12-05', '2026-12-07')
  assert.equal(payloads[0].check_date_to, 20261207)
  assert.equal(payloads.find(item => item.path.includes('/user_approvals/')).check_date_to, 20261207)
  assert.ok(payloads.slice(1).every(item => item.user_ids.join() === 'fixture'))
  assert.equal(result.meta.lastReturnedDay, '2026-12-05')
  assert.equal(result.meta.unavailablePeople, 1)
  assert.equal(result.meta.to, '2026-12-07')
  assert.equal(directoryCalls, 2)
  const warm = await pullAttendance('2026-12-06', '2026-12-07', result.roster)
  assert.equal(warm.meta.from, '2026-12-06')
  assert.equal(warm.meta.unavailablePeople, 1)
  assert.equal(directoryCalls, 2)
})
