import assert from 'node:assert/strict';
import test from 'node:test';
import { publishAttendance } from '../backend/apps/erp/feishu_node/bridge.mjs';

const columns = ['姓名', '部门', '统计区间', '出勤天数', '缺勤天数', '工时', '出勤率', '缺卡', '补卡', '外出', '请假', '更新时间'];
const input = { from: '2024-01-01', to: '2024-01-31', rows: [{name:'样例',hours:8}] };

test('overwrite validates the preview, preserves old records on create failure and never deletes new records', async () => {
  process.env.FEISHU_ATTENDANCE_BITABLE_APP_TOKEN = 'fixture';
  process.env.FEISHU_ATTENDANCE_TABLE_ID = 'tblFixture';
  let revision = 1;
  let fail = false;
  const writes = [];
  async function fake(path, options) {
    if (path.endsWith('tblFixture')) return {table:{name:'样例专用表'}};
    if (path.includes('/fields?')) return {items:columns.map(field_name => ({field_name}))};
    if (path.includes('/records?')) return {items:[{record_id:'old',fields:{工时:revision}}],total:1};
    writes.push([path,JSON.parse(options.body)]);
    if (path.endsWith('batch_create')) {
      if (fail) throw new TypeError('fixture transport failure');
      return {records:[{record_id:'new'}]};
    }
    return {records:[{record_id:'old',deleted:true}]};
  }
  const first = await publishAttendance('publish-preview', {}, fake);
  assert.equal(first.previous_count,1);
  assert.equal(writes.length,0);
  revision = 2;
  await assert.rejects(publishAttendance('publish', {...input,snapshot:first.snapshot}, fake), {code:'changed'});
  const current = await publishAttendance('publish-preview', {}, fake);
  const accepted = {...input,snapshot:current.snapshot};
  fail = true;
  await assert.rejects(publishAttendance('publish', accepted, fake), {code:'uncertain'});
  assert.equal(writes.length,1);
  fail = false;
  assert.equal((await publishAttendance('publish', accepted, fake)).count,1);
  assert.deepEqual(writes.at(-1)[1], {records:['old']});
});
