/**
 * Attendance board — Client module.
 *
 * Plain-JavaScript dynamic Client half: reads an exported attendance report
 * (.xlsx or .csv) in the browser, derives per-person results with fixed rules,
 * and renders a left-sidebar panel. Nothing is uploaded anywhere.
 */
var __attendanceBoard = (function () {
  'use strict';

  var NS = 'attendanceBoard';
  var PREFIX = 'dsh-ab';
  var React = null;

  /* ---------------------------------------------------------------- locale */

  var ZH = {
    'panel.title': '考勤统计',
    'panel.eyebrow': '团队考勤',
    'panel.subtitle': '从飞书同步或导入报表，按人汇总出勤、缺卡、请假与工时。',
    'overview.present': '工作日出勤',
    'trend.title': '每日出勤',
    'trend.sub': '当天出勤人数 / 应出勤人数',
    'section.people': '人员明细',
    'columns.more': '更多列 ▾',
    'columns.less': '收起列 ▴',
    'stat.unit.day': '天',
    'action.import': '导入报表',
    'action.change': '更换报表',
    'action.export': '导出 CSV',
    'action.publish': '发布到飞书',
    'publish.running': '发布中…',
    'publish.ok': '已发布 {n} 条到飞书表格',
    'publish.open': '打开表格',
    'publish.failed': '发布失败：',
    'action.sync': '从飞书同步',
    'sync.running': '同步中…',
    'sync.range': '同步区间',
    'sync.failed': '同步失败',
    'sync.notReady': '同步接口还没就绪，重启 DSH 后再试一次。',
    'sync.network': '连接飞书失败（网络异常），请检查网络后重试。',
    'sync.empty': '这段时间飞书没有返回考勤记录。',
    'sync.source': '飞书同步',
    'sync.permission': '飞书应用缺少权限：',
    'sync.hint': '按飞书考勤「打卡任务」直接拉取，不需要导出文件。',
    'empty.title': '把考勤报表拖到这里',
    'empty.desc': '支持飞书 / 钉钉导出的 .xlsx 与 .csv 报表，自动识别姓名、日期、打卡时间和每日考勤结果。',
    'empty.pick': '选择文件',
    'upload.dragging': '松开即可开始统计',
    'upload.processing': '正在解析…',
    'upload.tooBig': '文件超过 20 MB，请先精简后再试。',
    'rules.title': '统计规则',
    'rules.start': '上班时间',
    'rules.end': '下班时间',
    'rules.minHours': '单日有效出勤 ≥',
    'rules.minHoursHint': '当天打卡时长低于这个工时，按缺勤计算',
    'rules.sunday': '周日上班时间',
    'rules.sundayHint': '周日按这个时间开始算考勤（排班从 09:00 开始也按这里算）',
    'rules.crossDay': '跨天打卡截止',
    'rules.crossDayHint': '下班打卡跨到第二天时，只计算到这个时间，超过部分不计',
    'rules.derive': '按打卡推算迟到 / 早退',
    'rules.deriveHint': '报表自带每日考勤结果时以报表标注为准；打开后额外按打卡时间推算迟到、早退。',
    'search.placeholder': '搜索姓名',
    'filter.abnormal': '只看有异常的人',
    'stat.people': '统计人数',
    'stat.days': '统计天数',
    'stat.workdays': '应出勤天数',
    'stat.missing': '缺卡人次',
    'stat.leave': '请假合计（天）',
    'stat.absence': '缺勤天数',
    'stat.abnormal': '有异常的人',
    'stat.rate': '平均出勤率',
    'col.name': '姓名',
    'col.department': '部门',
    'col.present': '出勤天数',
    'col.absence': '缺勤天数',
    'col.hours': '工时（实际 / 应出勤）',
    'col.rate': '出勤率',
    'col.missing': '缺卡',
    'col.notClocked': '未打卡',
    'col.leave': '请假（天）',
    'col.outing': '外出',
    'col.abnormal': '异常天数',
    'col.detail': '每日明细',
    'table.empty': '没有符合条件的记录',
    'table.emptyHint': '换个关键词，或关闭“只看有异常的人”。',
    'table.noDaily': '这张报表只有汇总列，没有按日期记录的明细。',
    'day.empty': '无记录',
    'meta.file': '文件',
    'meta.sheet': '工作表',
    'meta.range': '统计区间',
    'meta.source': '数据来源',
    'sync.autoHint': '改区间后自动同步',
    'sync.live': '正在同步…',
    'range.thisMonth': '本月',
    'range.lastMonth': '上月',
    'rate.hint': '出勤率 ＝ 工作日出勤天数 ÷（应出勤天数 − 请假日），最高 100%；周末上班计入工时但不计入出勤率。',
    'detail.title': '每日明细',
    'detail.estimated': '工时按打卡时间估算',
    'status.normal': '正常',
    'status.missing': '缺卡',
    'status.notClocked': '未打卡',
    'status.leave': '请假',
    'status.outing': '外出',
    'status.absent': '缺勤',
    'status.late': '迟到',
    'status.early': '早退',
    'status.other': '其他',
    'status.short': '工时不足',
    'status.crossDay': '跨天超时',
    'status.remedy': '补卡',
    'status.overtime': '加班',
    'status.noNeedCheck': '无需打卡',
    'meta.remedies': '补卡',
    'meta.outings': '外出',
    'meta.leaves': '请假',
    'unit.hours': '小时',
    'unit.minutes': '分钟',
    'error.title': '这份报表没能解析',
    'error.emptyReport': '文件里没有可读取的内容，请确认选择的是考勤报表。',
    'error.noName': '没有找到“姓名”列，请确认这是按人导出的考勤报表。',
    'error.noDates': '没有找到按日期排列的出勤列，请使用飞书「考勤月度汇总」这类报表。',
    'error.noPeople': '报表里没有读到任何人员行。',
    'error.futureRange': '这个区间里还没有已经开始的日期，换一个区间试试。',
    'error.range': '请选择有效的同步区间。',
    'error.parse': '文件解析失败：',
    'weekday.0': '周日',
    'weekday.1': '周一',
    'weekday.2': '周二',
    'weekday.3': '周三',
    'weekday.4': '周四',
    'weekday.5': '周五',
    'weekday.6': '周六',
    'note.local': '解析与统计全部在本机浏览器内完成，报表不会离开这台电脑。',
    'note.rate': '出勤率按工作日计算；周末上班计入工时，但不计入出勤率。',
    'export.fileName': '考勤统计.csv',
  };

  var EN = {
    'panel.title': 'Attendance Board',
    'panel.eyebrow': 'TEAM ATTENDANCE',
    'panel.subtitle': 'Sync from Feishu or import a report to total attendance, missing punches, leave and hours per person.',
    'overview.present': 'Workdays present',
    'trend.title': 'Daily attendance',
    'trend.sub': 'Present / expected per day',
    'section.people': 'People',
    'columns.more': 'More columns',
    'columns.less': 'Fewer columns',
    'stat.unit.day': 'd',
    'action.import': 'Import report',
    'action.change': 'Change report',
    'action.export': 'Export CSV',
    'action.publish': 'Publish to Feishu',
    'publish.running': 'Publishing…',
    'publish.ok': 'Published {n} rows to the Feishu table',
    'publish.open': 'Open table',
    'publish.failed': 'Publish failed: ',
    'action.sync': 'Sync from Feishu',
    'sync.running': 'Syncing…',
    'sync.range': 'Sync range',
    'sync.failed': 'Sync failed',
    'sync.notReady': 'The sync endpoint is not ready yet — restart DSH and try again.',
    'sync.network': 'Could not reach Feishu (network error). Check the network and retry.',
    'sync.empty': 'Feishu returned no attendance records for this range.',
    'sync.source': 'Feishu sync',
    'sync.permission': 'The Feishu app is missing a scope: ',
    'sync.hint': 'Reads Feishu attendance punch tasks directly — no export file needed.',
    'empty.title': 'Drop your attendance report here',
    'empty.desc': 'Works with .xlsx and .csv exports: person names, dated columns, punch times and daily attendance results are detected automatically.',
    'empty.pick': 'Choose file',
    'upload.dragging': 'Release to start',
    'upload.processing': 'Reading…',
    'upload.tooBig': 'This file is larger than 20 MB. Please trim it first.',
    'rules.title': 'Rules',
    'rules.start': 'Work start',
    'rules.end': 'Work end',
    'rules.minHours': 'A day counts from',
    'rules.minHoursHint': 'A day whose punched hours are below this counts as absent',
    'rules.sunday': 'Sunday start',
    'rules.sundayHint': 'Sunday attendance starts at this time, even when the roster says 09:00',
    'rules.crossDay': 'Cross-day cutoff',
    'rules.crossDayHint': 'A clock-out after midnight counts only up to this time',
    'rules.derive': 'Derive late / early from punches',
    'rules.deriveHint': 'When the report already labels each day, its labels win; this also compares punch times.',
    'search.placeholder': 'Search by name',
    'filter.abnormal': 'Only people with issues',
    'stat.people': 'People',
    'stat.days': 'Days',
    'stat.workdays': 'Workdays expected',
    'stat.missing': 'Missing punches',
    'stat.leave': 'Leave (days)',
    'stat.absence': 'Absent days',
    'stat.abnormal': 'People with issues',
    'stat.rate': 'Average attendance',
    'col.name': 'Name',
    'col.department': 'Department',
    'col.present': 'Days present',
    'col.absence': 'Absent days',
    'col.hours': 'Hours (actual / expected)',
    'col.rate': 'Attendance',
    'col.missing': 'Missing',
    'col.notClocked': 'Not clocked',
    'col.leave': 'Leave (d)',
    'col.outing': 'Outings',
    'col.abnormal': 'Issue days',
    'col.detail': 'Daily detail',
    'table.empty': 'No matching records',
    'table.emptyHint': 'Try another keyword, or turn off “Only people with issues”.',
    'table.noDaily': 'This report only has summary columns, without per-day detail.',
    'day.empty': 'No record',
    'meta.file': 'File',
    'meta.sheet': 'Sheet',
    'meta.range': 'Period',
    'meta.source': 'Source',
    'sync.autoHint': 'Re-syncs when the range changes',
    'sync.live': 'Syncing…',
    'range.thisMonth': 'This month',
    'range.lastMonth': 'Last month',
    'rate.hint': 'Attendance = workday days present ÷ (workdays expected − leave days), capped at 100%; weekend work counts toward hours only.',
    'detail.title': 'Daily detail',
    'detail.estimated': 'Hours estimated from punch times',
    'status.normal': 'On time',
    'status.short': 'Under hours',
    'status.crossDay': 'Late clock-out',
    'status.remedy': 'Make-up',
    'status.overtime': 'Overtime',
    'status.noNeedCheck': 'No punch needed',
    'meta.remedies': 'Make-up punches',
    'meta.outings': 'Outings',
    'meta.leaves': 'Leave',
    'unit.hours': 'h',
    'status.missing': 'Missing',
    'status.notClocked': 'Not clocked',
    'status.leave': 'Leave',
    'status.outing': 'Outing',
    'status.absent': 'Absent',
    'status.late': 'Late',
    'status.early': 'Early leave',
    'status.other': 'Other',
    'unit.minutes': 'min',
    'error.title': 'This report could not be read',
    'error.emptyReport': 'The file has no readable content — make sure it is an attendance report.',
    'error.noName': 'No “name” column was found. Make sure the report is exported per person.',
    'error.noDates': 'No dated attendance columns were found. Use a per-day report such as Feishu’s monthly attendance summary.',
    'error.noPeople': 'No people rows were read from the report.',
    'error.futureRange': 'This range has no day that has already started — pick another range.',
    'error.range': 'Choose a valid sync range.',
    'error.parse': 'Parsing failed: ',
    'weekday.0': 'Sun',
    'weekday.1': 'Mon',
    'weekday.2': 'Tue',
    'weekday.3': 'Wed',
    'weekday.4': 'Thu',
    'weekday.5': 'Fri',
    'weekday.6': 'Sat',
    'note.local': 'Everything is parsed and computed in this browser tab; the report never leaves this computer.',
    'note.rate': 'Attendance uses workdays only; weekend work counts toward hours, not the rate.',
    'export.fileName': 'attendance.csv',
  };

  /* ----------------------------------------------------------- text utils */

  function pad2(value) {
    return value < 10 ? '0' + value : String(value);
  }

  function normalize(value) {
    if (value == null) return '';
    return String(value).replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  }

  function decodeUtf8(bytes) {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  }

  function decodeText(bytes) {
    var text = decodeUtf8(bytes).replace(/^\ufeff/, '');
    if (text.indexOf('\ufffd') !== -1) {
      try {
        var gbk = new TextDecoder('gbk').decode(bytes).replace(/^\ufeff/, '');
        if (gbk.indexOf('\ufffd') === -1) return gbk;
      } catch (err) {
        /* keep the utf-8 decode */
      }
    }
    return text;
  }

  function decodeXmlEntities(text) {
    return text.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, function (match, entity) {
      switch (entity) {
        case 'amp': return '&';
        case 'lt': return '<';
        case 'gt': return '>';
        case 'quot': return '"';
        case 'apos': return "'";
        default: break;
      }
      if (entity.charAt(0) === '#') {
        var code = entity.charAt(1).toLowerCase() === 'x'
          ? parseInt(entity.slice(2), 16)
          : parseInt(entity.slice(1), 10);
        if (isFinite(code)) return String.fromCodePoint(code);
      }
      return match;
    });
  }

  function stripTags(xml) {
    return decodeXmlEntities(String(xml).replace(/<[^>]*>/g, ''));
  }

  function toMinutes(text) {
    var match = /^(\d{1,2}):(\d{2})$/.exec(normalize(text));
    if (!match) return null;
    var hours = parseInt(match[1], 10);
    var minutes = parseInt(match[2], 10);
    if (hours > 23 || minutes > 59) return null;
    return hours * 60 + minutes;
  }

  function toNumber(value) {
    var text = normalize(value).replace(/[^\d.\-]/g, '');
    if (!text || text === '-' || text === '.') return null;
    var number = parseFloat(text);
    return isFinite(number) ? number : null;
  }

  /* --------------------------------------------------------------- unzip */

  function viewOf(bytes) {
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  function u16(view, offset) {
    return view.getUint16(offset, true);
  }

  function u32(view, offset) {
    return view.getUint32(offset, true);
  }

  async function inflateRaw(bytes) {
    if (typeof DecompressionStream !== 'function') {
      throw new Error('DecompressionStream is unavailable');
    }
    var stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    var buffer = await new Response(stream).arrayBuffer();
    return new Uint8Array(buffer);
  }

  async function unzip(bytes) {
    var view = viewOf(bytes);
    var end = -1;
    var lowest = Math.max(0, bytes.length - 66000);
    for (var i = bytes.length - 22; i >= lowest; i--) {
      if (u32(view, i) === 0x06054b50) {
        end = i;
        break;
      }
    }
    if (end < 0) throw new Error('not-a-zip');
    var total = u16(view, end + 10);
    var offset = u32(view, end + 16);
    var entries = new Map();
    var pointer = offset;
    for (var n = 0; n < total; n++) {
      if (pointer + 46 > bytes.length || u32(view, pointer) !== 0x02014b50) break;
      var method = u16(view, pointer + 10);
      var compressedSize = u32(view, pointer + 20);
      var nameLength = u16(view, pointer + 28);
      var extraLength = u16(view, pointer + 30);
      var commentLength = u16(view, pointer + 32);
      var localOffset = u32(view, pointer + 42);
      var name = decodeUtf8(bytes.subarray(pointer + 46, pointer + 46 + nameLength));
      entries.set(name, { method: method, compressedSize: compressedSize, localOffset: localOffset });
      pointer += 46 + nameLength + extraLength + commentLength;
    }
    return {
      names: function () {
        return Array.from(entries.keys());
      },
      read: async function (name) {
        var entry = entries.get(name);
        if (!entry) return null;
        var local = entry.localOffset;
        if (u32(view, local) !== 0x04034b50) return null;
        var localName = u16(view, local + 26);
        var localExtra = u16(view, local + 28);
        var start = local + 30 + localName + localExtra;
        var data = bytes.subarray(start, start + entry.compressedSize);
        if (entry.method === 0) return data;
        if (entry.method === 8) return await inflateRaw(data);
        throw new Error('unsupported-zip-method');
      },
    };
  }

  /* ------------------------------------------------------------ xlsx read */

  function columnIndex(letters) {
    var index = 0;
    for (var i = 0; i < letters.length; i++) {
      index = index * 26 + (letters.charCodeAt(i) - 64);
    }
    return index - 1;
  }

  function parseSheetXml(xml, shared) {
    var rows = new Map();
    var maxRow = 0;
    var maxCol = 0;
    var rowPattern = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g;
    var rowMatch;
    while ((rowMatch = rowPattern.exec(xml))) {
      var rowAttr = rowMatch[1] || '';
      var rowNumber = parseInt((/r="(\d+)"/.exec(rowAttr) || [0, '0'])[1], 10);
      if (!rowNumber) rowNumber = maxRow + 1;
      var body = rowMatch[2] || '';
      var cells = {};
      var cellPattern = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
      var cellMatch;
      while ((cellMatch = cellPattern.exec(body))) {
        var attrs = cellMatch[1] || '';
        var refMatch = /r="([A-Z]+)(\d+)"/.exec(attrs);
        if (!refMatch) continue;
        var col = columnIndex(refMatch[1]);
        var type = (/t="([^"]+)"/.exec(attrs) || [0, ''])[1];
        var inner = cellMatch[2] || '';
        var value = '';
        if (type === 's') {
          var sharedMatch = /<v>([\s\S]*?)<\/v>/.exec(inner);
          if (sharedMatch) {
            var index = parseInt(decodeXmlEntities(sharedMatch[1]), 10);
            value = shared[index] != null ? shared[index] : '';
          }
        } else if (type === 'inlineStr') {
          value = stripTags(inner.replace(/<rPh\b[\s\S]*?<\/rPh>/g, ''));
        } else if (type === 'b') {
          var boolMatch = /<v>([\s\S]*?)<\/v>/.exec(inner);
          value = boolMatch && decodeXmlEntities(boolMatch[1]) === '1' ? 'TRUE' : 'FALSE';
        } else {
          var valueMatch = /<v>([\s\S]*?)<\/v>/.exec(inner);
          value = valueMatch ? decodeXmlEntities(valueMatch[1]) : stripTags(inner);
        }
        cells[col] = value;
        if (col + 1 > maxCol) maxCol = col + 1;
      }
      rows.set(rowNumber, cells);
      if (rowNumber > maxRow) maxRow = rowNumber;
    }
    var matrix = [];
    for (var r = 1; r <= maxRow; r++) {
      var cellsOfRow = rows.get(r) || {};
      var line = new Array(maxCol);
      for (var c = 0; c < maxCol; c++) {
        line[c] = cellsOfRow[c] != null ? cellsOfRow[c] : '';
      }
      matrix.push(line);
    }
    return matrix;
  }

  async function firstSheetPath(zip) {
    var workbook = await zip.read('xl/workbook.xml');
    var rels = await zip.read('xl/_rels/workbook.xml.rels');
    if (workbook && rels) {
      var workbookText = decodeUtf8(workbook);
      var relsText = decodeUtf8(rels);
      var sheetTag = /<sheet\b[^>]*>/.exec(workbookText);
      if (sheetTag) {
        var idMatch = /r:id="([^"]+)"/.exec(sheetTag[0]);
        if (idMatch) {
          var rid = idMatch[1];
          var relPattern = new RegExp('<Relationship\\b[^>]*Id="' + rid.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '"[^>]*>');
          var relTag = relPattern.exec(relsText);
          if (relTag) {
            var targetMatch = /Target="([^"]+)"/.exec(relTag[0]);
            if (targetMatch) {
              var target = targetMatch[1].replace(/^\.\//, '');
              if (target.charAt(0) === '/') return target.slice(1);
              return 'xl/' + target;
            }
          }
        }
      }
    }
    var worksheets = zip.names().filter(function (name) {
      return /^xl\/worksheets\/[^/]+\.xml$/.test(name);
    });
    worksheets.sort();
    return worksheets[0] || '';
  }

  async function parseXlsx(bytes) {
    var zip = await unzip(bytes);
    var shared = [];
    var sharedBytes = await zip.read('xl/sharedStrings.xml');
    if (sharedBytes) {
      var sharedText = decodeUtf8(sharedBytes);
      var pattern = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
      var match;
      while ((match = pattern.exec(sharedText))) {
        shared.push(stripTags(match[1].replace(/<rPh\b[\s\S]*?<\/rPh>/g, '')));
      }
    }
    var path = await firstSheetPath(zip);
    if (!path) throw new Error('no-worksheet');
    var sheetBytes = await zip.read(path);
    if (!sheetBytes) throw new Error('no-worksheet');
    return { matrix: parseSheetXml(decodeUtf8(sheetBytes), shared), sheetName: path.split('/').pop() };
  }

  /* ------------------------------------------------------------- csv read */

  function parseDelimited(text) {
    var clean = String(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    var newline = clean.indexOf('\n');
    var firstLine = newline >= 0 ? clean.slice(0, newline) : clean;
    var tabs = (firstLine.match(/\t/g) || []).length;
    var commas = (firstLine.match(/,/g) || []).length;
    var semis = (firstLine.match(/;/g) || []).length;
    var delimiter = ',';
    if (tabs > commas && tabs >= semis) delimiter = '\t';
    else if (semis > commas && semis > tabs) delimiter = ';';

    var rows = [];
    var row = [];
    var field = '';
    var quoted = false;
    for (var i = 0; i < clean.length; i++) {
      var ch = clean.charAt(i);
      if (quoted) {
        if (ch === '"') {
          if (clean.charAt(i + 1) === '"') {
            field += '"';
            i++;
          } else {
            quoted = false;
          }
        } else {
          field += ch;
        }
      } else if (ch === '"') {
        quoted = true;
      } else if (ch === delimiter) {
        row.push(field);
        field = '';
      } else if (ch === '\n') {
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
      } else {
        field += ch;
      }
    }
    if (field || row.length) {
      row.push(field);
      rows.push(row);
    }
    return { matrix: rows, sheetName: 'CSV' };
  }

  /* --------------------------------------------------------- model: cells */

  var NAME_HEADERS = ['姓名', '员工姓名', '员工', '人员', '成员', '名字', '负责人'];

  function cellAt(matrix, row, col) {
    var line = matrix[row];
    if (!line || col < 0) return '';
    return normalize(line[col]);
  }

  function locateHeader(matrix) {
    var limit = Math.min(matrix.length, 15);
    for (var r = 0; r < limit; r++) {
      var line = matrix[r] || [];
      for (var c = 0; c < line.length; c++) {
        var text = normalize(line[c]);
        if (!text) continue;
        for (var i = 0; i < NAME_HEADERS.length; i++) {
          var header = NAME_HEADERS[i];
          if (text === header || (text.indexOf(header) >= 0 && text.length <= 8)) {
            // Two-row exports put the dated columns below the group row; a flat
            // CSV keeps them on the same row as the name column.
            return { nameRow: r, nameCol: c, subRow: hasDateHeader(line, c) ? r : r + 1 };
          }
        }
      }
    }
    return null;
  }

  function hasDateHeader(line, skipCol) {
    for (var i = 0; i < line.length; i++) {
      if (i === skipCol) continue;
      if (parseDateHeader(normalize(line[i]))) return true;
    }
    return false;
  }

  function weekdayIndexOf(iso) {
    var parts = iso.split('-');
    var date = new Date(Date.UTC(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10)));
    return date.getUTCDay();
  }

  function parseDateHeader(text) {
    var value = normalize(text);
    if (!value) return null;
    var full = /(\d{4})\s*[-\/.]\s*(\d{1,2})\s*[-\/.]\s*(\d{1,2})/.exec(value);
    if (full) {
      var year = parseInt(full[1], 10);
      var month = parseInt(full[2], 10);
      var day = parseInt(full[3], 10);
      if (month < 1 || month > 12 || day < 1 || day > 31) return null;
      var iso = year + '-' + pad2(month) + '-' + pad2(day);
      return { date: iso, monthDay: pad2(month) + '-' + pad2(day), weekdayIndex: weekdayIndexOf(iso) };
    }
    var short = /^(\d{1,2})\s*[-\/.]\s*(\d{1,2})$/.exec(value);
    if (short) {
      var monthShort = parseInt(short[1], 10);
      var dayShort = parseInt(short[2], 10);
      if (monthShort < 1 || monthShort > 12 || dayShort < 1 || dayShort > 31) return null;
      var isoShort = window.DongboFeishuTeam.beijingCalendarDate().getFullYear() + '-' + pad2(monthShort) + '-' + pad2(dayShort);
      return { date: isoShort, monthDay: pad2(monthShort) + '-' + pad2(dayShort), weekdayIndex: weekdayIndexOf(isoShort) };
    }
    return null;
  }

  function groupHeaderAt(matrix, row, col) {
    for (var c = col; c >= 0; c--) {
      var text = cellAt(matrix, row, c);
      if (text) return text;
    }
    return '';
  }

  var STATUS_HINTS = /正常|缺卡|补卡|请假|外出|外勤|迟到|早退|旷工|缺勤|未打卡|出差|无需打卡|加班/;

  function sniffKind(matrix, col, fromRow) {
    var statusish = 0;
    var punchish = 0;
    var limit = Math.min(matrix.length, fromRow + 6);
    for (var r = fromRow; r < limit; r++) {
      var text = cellAt(matrix, r, col);
      if (!text || text === '-') continue;
      if (STATUS_HINTS.test(text)) statusish++;
      else if (/\d{1,2}:\d{2}/.test(text)) punchish++;
    }
    if (statusish && statusish >= punchish) return 'status';
    if (punchish) return 'punch';
    return '';
  }

  var SUMMARY_KEYS = [
    { key: 'department', test: /部门/ },
    { key: 'expectedHours', test: /应出勤/ },
    { key: 'workDaysReport', test: /工作日.*出勤.*天/ },
    { key: 'restDaysReport', test: /休息日.*出勤.*天/ },
    { key: 'actualHours', test: /实际.*出勤.*(时长|小时)/ },
    { key: 'inShiftHours', test: /班内.*(工作|工时)/ },
    { key: 'outingHours', test: /外出.*(时长|小时)/ },
    { key: 'reclockCount', test: /补卡/ },
    { key: 'overtimeHours', test: /加班/ },
    { key: 'lateCount', test: /迟到/ },
    { key: 'earlyCount', test: /早退/ },
  ];

  function readHeaderColumns(matrix, header) {
    var summaryRow = header.subRow;
    var groupRow = header.subRow === header.nameRow ? -1 : header.nameRow;
    var width = 0;
    for (var r = 0; r < matrix.length; r++) {
      if (matrix[r] && matrix[r].length > width) width = matrix[r].length;
    }
    var dates = [];
    var summary = {};
    for (var col = 0; col < width; col++) {
      if (col === header.nameCol) continue;
      var sub = cellAt(matrix, summaryRow, col);
      var group = groupRow >= 0 ? groupHeaderAt(matrix, groupRow, col) : '';
      var date = parseDateHeader(sub);
      if (date) {
        var kind = '';
        if (/排班/.test(group)) kind = 'shift';
        else if (/打卡/.test(group)) kind = 'punch';
        else if (/结果|考勤/.test(group)) kind = 'status';
        if (!kind) kind = sniffKind(matrix, col, summaryRow + 1);
        if (kind) {
          dates.push({ date: date.date, monthDay: date.monthDay, weekdayIndex: date.weekdayIndex, col: col, kind: kind });
        }
        continue;
      }
      // A summary column may carry its title on the group row (for example
      // "部门" beside the date blocks); fall back to it when the sub row is blank.
      var label = sub || (groupRow >= 0 ? cellAt(matrix, groupRow, col) : '');
      if (!label) continue;
      for (var i = 0; i < SUMMARY_KEYS.length; i++) {
        if (!summary[SUMMARY_KEYS[i].key] && SUMMARY_KEYS[i].test.test(label)) {
          summary[SUMMARY_KEYS[i].key] = col;
          break;
        }
      }
    }
    dates.sort(function (a, b) {
      if (a.date === b.date) return a.col - b.col;
      return a.date < b.date ? -1 : 1;
    });
    return { dates: dates, summary: summary };
  }

  /* ------------------------------------------------- model: token parsing */

  var LEAVE_PATTERN = /请假|事假|病假|年假|调休|婚假|产假|丧假|陪产假|育儿假|工伤假|补休/;
  var OUTING_PATTERN = /外出|外勤|出差/;

  function classifyLabel(label) {
    if (/尚未打卡|未打卡/.test(label)) return 'notClocked';
    if (/无效打卡/.test(label)) return 'missing';
    if (/补卡/.test(label)) return 'remedy';
    if (/无需打卡/.test(label)) return 'noNeedCheck';
    if (/缺卡/.test(label)) return 'missing';
    if (LEAVE_PATTERN.test(label)) return 'leave';
    if (/旷工|缺勤/.test(label)) return 'absent';
    if (OUTING_PATTERN.test(label)) return 'outing';
    if (/加班/.test(label)) return 'overtime';
    if (/迟到/.test(label)) return 'late';
    if (/早退/.test(label)) return 'early';
    if (/正常|已打卡|出勤/.test(label)) return 'normal';
    return 'other';
  }

  function tokenInterval(detail) {
    var match = /^(\d{1,2}):(\d{2})\s*[-~—]\s*(\d{1,2}):(\d{2})$/.exec(normalize(detail));
    if (!match) return null;
    var start = parseInt(match[1], 10) * 60 + parseInt(match[2], 10);
    var end = parseInt(match[3], 10) * 60 + parseInt(match[4], 10);
    if (end <= start) end += 24 * 60;
    return [start, end];
  }

  function tokenRange(detail) {
    var interval = tokenInterval(detail);
    return interval ? interval[1] - interval[0] : null;
  }

  function unionMinutes(intervals) {
    if (!intervals.length) return 0;
    var sorted = intervals.slice().sort(function (left, right) { return left[0] - right[0]; });
    var total = 0;
    var start = sorted[0][0];
    var end = sorted[0][1];
    for (var i = 1; i < sorted.length; i++) {
      var nextStart = sorted[i][0];
      var nextEnd = sorted[i][1];
      if (nextStart <= end) {
        if (nextEnd > end) end = nextEnd;
      } else {
        total += end - start;
        start = nextStart;
        end = nextEnd;
      }
    }
    total += end - start;
    return Math.min(total, 24 * 60);
  }

  function overlapIntervals(left, right) {
    return left.flatMap(function (a) {
      return right.map(function (b) { return [Math.max(a[0], b[0]), Math.min(a[1], b[1])]; })
        .filter(function (part) { return part[1] > part[0]; });
    });
  }

  function parseStatusTokens(text) {
    var value = normalize(text);
    if (!value || value === '-') return [];
    var tokens = [];
    value.split(/[;；]/).forEach(function (segment) {
      segment.split(/[,，]/).forEach(function (piece) {
        var raw = normalize(piece);
        if (!raw || raw === '-') return;
        var match = /^([^()（）]*)[(（]([^)）]*)[)）]$/.exec(raw);
        var label = match ? normalize(match[1]) : raw;
        var detail = match ? normalize(match[2]) : '';
        if (!label) return;
        tokens.push({
          label: label,
          detail: detail === '-' ? '' : detail,
          kind: classifyLabel(label),
          half: /上午|下午/.test(detail),
        });
      });
    });
    return tokens;
  }

  function parsePunches(text) {
    var value = normalize(text);
    if (!value || value === '-') return [];
    var punches = [];
    value.split(/[,，]/).forEach(function (piece) {
      var raw = normalize(piece);
      if (!raw || raw === '-') return;
      var match = /(\d{1,2})[:：](\d{2})/.exec(raw);
      if (!match) return;
      punches.push({
        minutes: parseInt(match[1], 10) * 60 + parseInt(match[2], 10),
        time: pad2(parseInt(match[1], 10)) + ':' + match[2],
        flag: raw.replace(/[\d:：\s,，-]/g, ''),
      });
    });
    // Keep the recorded order: the first punch is a clock-in and the last one a
    // clock-out, even when a night shift crosses midnight.
    return punches;
  }

  var DAY_PRIORITY = ['absent', 'missing', 'notClocked', 'late', 'early', 'short', 'leave', 'outing', 'overtime', 'remedy', 'noNeedCheck', 'normal', 'other'];

  function classifyDay(tokens) {
    var kinds = tokens.map(function (token) { return token.kind; });
    for (var i = 0; i < DAY_PRIORITY.length; i++) {
      if (kinds.indexOf(DAY_PRIORITY[i]) >= 0) return DAY_PRIORITY[i];
    }
    return 'none';
  }

  /* --------------------------------------------------------- model: build */

  var DEFAULT_RULES = { startTime: '09:00', endTime: '18:00', sundayStart: '14:00', crossDayEnd: '01:00', minDailyHours: 4, deriveLate: false };
  var DAILY_HOURS = 8;

  function uniqueDates(dateColumns) {
    var seen = {};
    var list = [];
    dateColumns.forEach(function (item) {
      if (seen[item.date]) return;
      seen[item.date] = true;
      list.push({ date: item.date, monthDay: item.monthDay, weekdayIndex: item.weekdayIndex });
    });
    return list;
  }

  function buildModel(matrix, options) {
    var rules = {
      startTime: (options && options.startTime) || DEFAULT_RULES.startTime,
      endTime: (options && options.endTime) || DEFAULT_RULES.endTime,
      sundayStart: (options && options.sundayStart) || DEFAULT_RULES.sundayStart,
      crossDayEnd: (options && options.crossDayEnd) || DEFAULT_RULES.crossDayEnd,
      minDailyHours: options && options.minDailyHours != null ? Number(options.minDailyHours) : DEFAULT_RULES.minDailyHours,
      deriveLate: !!(options && options.deriveLate),
    };
    rules.startMinutes = toMinutes(rules.startTime);
    rules.endMinutes = toMinutes(rules.endTime);
    rules.sundayStartMinutes = toMinutes(rules.sundayStart);
    rules.crossDayEndMinutes = toMinutes(rules.crossDayEnd);
    if (rules.crossDayEndMinutes == null) rules.crossDayEndMinutes = toMinutes(DEFAULT_RULES.crossDayEnd);
    if (!matrix || !matrix.length) throw new Error('ATT_EMPTY_REPORT');
    var header = locateHeader(matrix);
    if (!header) throw new Error('ATT_NO_NAME');
    var columns = readHeaderColumns(matrix, header);
    if (!columns.dates.length) throw new Error('ATT_NO_DATES');

    // Days after today are scheduled shifts, not attendance results: they must
    // never inflate 缺勤 or show up as 未打卡.
    var today = (options && options.today) || todayIso();
    var liveFacts = options && options.liveFacts;
    var live = Array.isArray(liveFacts);
    var personKeys = (options && options.personKeys) || [];
    var observedAt = Date.parse((options && options.pulledAt) || '') || Date.now();
    var liveColumns = {
      dates: columns.dates.filter(function (item) { return item.date <= today; }),
      summary: columns.summary,
    };
    if (!liveColumns.dates.length) throw new Error('ATT_FUTURE_ONLY');

    var startMinutes = toMinutes(rules.startTime);
    var endMinutes = toMinutes(rules.endTime);

    var people = [];
    for (var row = header.subRow + 1; row < matrix.length; row++) {
      var name = cellAt(matrix, row, header.nameCol);
      if (!name) continue;
      if (/^(合计|总计|平均|小计|汇总)/.test(name) || /合计$/.test(name)) continue;
      people.push(readPerson(matrix, row, name, liveColumns, {
        startMinutes: startMinutes,
        endMinutes: endMinutes,
        sundayStartMinutes: rules.sundayStartMinutes,
        crossDayEndMinutes: rules.crossDayEndMinutes,
        minDailyHours: rules.minDailyHours,
        deriveLate: rules.deriveLate,
        today: today,
        live: live,
        observedAt: observedAt,
      }, live ? liveFacts[row - header.subRow - 1] || {} : null, personKeys[row - header.subRow - 1] || row));
    }
    if (!people.length) throw new Error('ATT_NO_PEOPLE');

    var dates = uniqueDates(liveColumns.dates);
    var scheduledDates = {};
    people.forEach(function (person) {
      person.days.forEach(function (day) {
        if (day.accountableDays > 0 || day.leaveCredit > 0) scheduledDates[day.date] = true;
      });
    });
    var workdays = Object.keys(scheduledDates).length;

    var stats = {
      people: people.length,
      days: dates.length,
      workdays: workdays,
      missing: 0,
      notClocked: 0,
      leaveDays: 0,
      outing: 0,
      remedies: 0,
      absenceDays: 0,
      abnormalPeople: 0,
      attendanceCredit: 0,
      accountableDays: 0,
      actualHours: 0,
      expectedHours: 0,
    };
    people.forEach(function (person) {
      stats.missing += person.missing;
      stats.notClocked += person.notClocked;
      stats.leaveDays += person.leaveDays;
      stats.outing += person.outing;
      stats.remedies += person.remedies;
      stats.absenceDays += person.absenceDays;
      if (person.abnormalDays > 0) stats.abnormalPeople++;
      stats.attendanceCredit += person.attendanceCredit;
      stats.accountableDays += person.accountableDays;
      if (person.actualHours != null) stats.actualHours += person.actualHours;
      if (person.expectedHours != null) stats.expectedHours += person.expectedHours;
    });
    stats.avgRate = stats.accountableDays ? stats.attendanceCredit / stats.accountableDays : null;

    var daily = dates.map(function (item) {
      var present = 0;
      var expected = 0;
      var coverage = 0;
      var liveToday = live && item.date === today;
      var clocked = 0;
      people.forEach(function (person) {
        var day = null;
        for (var i = 0; i < person.days.length; i++) {
          if (person.days[i].date === item.date) { day = person.days[i]; break; }
        }
        if (!day) return;
        if (day.coverage === 'reported') coverage++;
        if (day.punches.length) clocked++;
        expected += day.accountableDays;
        present += day.attendanceCredit;
      });
      return {
        date: item.date,
        monthDay: item.monthDay,
        weekdayIndex: item.weekdayIndex,
        present: present,
        expected: expected,
        coverage: coverage,
        liveToday: liveToday,
        clocked: clocked,
        rate: expected ? present / expected : null,
      };
    });

    return {
      people: people,
      dates: dates,
      publishedDates: live ? dates.filter(function (day) { return day.date < today; }) : dates,
      workdays: workdays,
      hasDaily: dates.length > 0,
      daily: daily,
      stats: stats,
      rules: rules,
    };
  }

  function readPerson(matrix, row, name, columns, rules, facts, rowKey) {
    var person = {
      rowKey: rowKey,
      name: name,
      days: [],
      presentDays: 0,
      presentWorkdays: 0,
      leaveWorkdays: 0,
      normalDays: 0,
      missing: 0,
      notClocked: 0,
      leaveDays: 0,
      outing: 0,
      field: 0,
      absent: 0,
      late: 0,
      early: 0,
      remedies: 0,
      crossDayDays: 0,
      abnormalDays: 0,
      expectedHours: null,
      actualHours: null,
      estimatedHours: false,
      estimatedExpected: false,
      inShiftHours: null,
      outingHours: null,
      reclockCount: null,
      overtimeHours: null,
      workdays: 0,
      workDaysReport: null,
      absenceDays: 0,
      shortDays: 0,
      department: '',
      rate: null,
      attendanceCredit: 0,
      accountableDays: 0,
    };

    var byDate = new Map();
    columns.dates.forEach(function (item) {
      if (!byDate.has(item.date)) {
        byDate.set(item.date, {
          date: item.date,
          monthDay: item.monthDay,
          weekdayIndex: item.weekdayIndex,
          punchesCell: '',
          statusCell: '',
          shiftCell: '',
          hasPunchColumn: false,
          hasStatusColumn: false,
        });
      }
      var day = byDate.get(item.date);
      var text = cellAt(matrix, row, item.col);
      if (item.kind === 'punch') {
        day.punchesCell = text;
        day.hasPunchColumn = true;
      } else if (item.kind === 'shift') {
        day.shiftCell = text;
      } else {
        day.statusCell = text;
        day.hasStatusColumn = true;
      }
    });

    var dates = Array.from(byDate.values()).sort(function (a, b) {
      return a.date < b.date ? -1 : a.date > b.date ? 1 : 0;
    });

    var workedTotal = 0;
    var minDailyHours = rules.minDailyHours;

    dates.forEach(function (raw) {
      var fact = facts && facts[raw.date];
      var shiftInterval = tokenInterval(raw.shiftCell);
      var scheduled = false;
      var shiftStart = null;
      var shiftEnd = null;
      var shiftMinutes = 0;
      if (shiftInterval && shiftInterval[1] > shiftInterval[0]) {
        scheduled = true;
        shiftStart = shiftInterval[0];
        shiftEnd = shiftInterval[1];
        // Sunday work starts in the afternoon by company rule, even when the
        // roster says 09:00.
        if (raw.weekdayIndex === 0 && rules.sundayStartMinutes != null && shiftStart < rules.sundayStartMinutes) {
          shiftStart = rules.sundayStartMinutes;
        }
        shiftMinutes = Math.max(0, shiftEnd - shiftStart);
      }
      if (fact && fact.scheduled.length) {
        scheduled = true;
        shiftStart = Math.min.apply(null, fact.scheduled.map(function (interval) { return interval[0]; }));
        shiftEnd = Math.max.apply(null, fact.scheduled.map(function (interval) { return interval[1]; }));
        shiftMinutes = unionMinutes(fact.scheduled);
      }

      var punches = parsePunches(raw.punchesCell);
      var tokens = parseStatusTokens(raw.statusCell);

      if (!raw.hasStatusColumn && punches.length) {
        tokens = deriveTokensFromPunches(punches, {
          startMinutes: shiftStart != null ? shiftStart : rules.startMinutes,
          endMinutes: shiftEnd != null ? shiftEnd : rules.endMinutes,
        });
      } else if (rules.deriveLate && punches.length >= 2) {
        tokens = tokens.concat(deriveLateTokens(punches, {
          startMinutes: shiftStart != null ? shiftStart : rules.startMinutes,
          endMinutes: shiftEnd != null ? shiftEnd : rules.endMinutes,
        }, tokens));
      }

      var crossDayLimit = 24 * 60 + (rules.crossDayEndMinutes != null ? rules.crossDayEndMinutes : 60);
      var crossDayExceeded = false;
      var approvedDuty = [];
      var intervals = [];
      if (fact) {
        // An approved trip or outing covers the work shift, including on a multi-day approval.
        var shiftForDuty = fact.scheduled.length ? fact.scheduled : [[rules.startMinutes, rules.endMinutes]];
        approvedDuty = overlapIntervals(fact.approvedWork, shiftForDuty);
        intervals = fact.work.concat(approvedDuty, fact.overtime);
      }
      if (!rules.live && punches.length >= 2) {
        var firstPunch = punches[0].minutes;
        var lastPunch = punches[punches.length - 1].minutes;
        if (lastPunch < firstPunch) {
          lastPunch += 24 * 60;
          // A clock-out past the cutoff is truncated and flagged as an anomaly.
          if (lastPunch > crossDayLimit) crossDayExceeded = true;
        }
        intervals.push([firstPunch, lastPunch]);
      }

      // Approved 外出 / 出差 / 加班 add time the punches cannot show. Merge all
      // intervals so overlapping records are never double counted. Any approved
      // covering record also makes the day count as attendance.
      var hasRemedy = false;
      var hasCoveringApproval = false;
      tokens.forEach(function (token) {
        if (token.kind === 'outing' || token.kind === 'overtime') {
          hasCoveringApproval = true;
          var interval = tokenInterval(token.detail);
          if (interval && !rules.live) intervals.push(interval);
        }
        if (token.kind === 'remedy') hasRemedy = true;
      });

      // A clock-out that crosses midnight only counts up to the configured
      // cutoff (default 01:00); anything later is clamped, not credited.
      intervals = intervals.filter(function (interval) {
        if (interval[0] >= crossDayLimit) return false;
        if (interval[1] > crossDayLimit) {
          crossDayExceeded = true;
          interval = [interval[0], crossDayLimit];
        }
        return interval[1] > interval[0];
      }).map(function (interval) {
        return [interval[0], Math.min(interval[1], crossDayLimit)];
      });

      var workedMinutes = unionMinutes(intervals);
      var dayHours = workedMinutes / 60;
      var kind = classifyDay(tokens);
      if (!tokens.length && punches.length) kind = 'normal';
      // A day counts as attendance at the minimum hours, or when an approved
      // 补卡 / 外出 / 出差 / 加班 covers it.
      var effective = rules.live ? (workedMinutes > 0 && dayHours >= minDailyHours) ||
        approvedDuty.length > 0 || (fact && fact.overtime.length > 0 && workedMinutes > 0) ||
        (hasRemedy && punches.length > 0 && !tokens.some(function (token) {
          return ['missing', 'notClocked', 'absent'].includes(token.kind);
        })) : hasRemedy || hasCoveringApproval || dayHours >= minDailyHours;
      if (!effective && dayHours > 0 && (kind === 'normal' || kind === 'none')) kind = 'short';

      var leaveTokens = tokens.filter(function (token) { return token.kind === 'leave'; });
      var leave = 0;
      if (leaveTokens.length) {
        // A report often pairs a whole-shift summary token with the concrete
        // half-day one ("请假(-);事假(下午)"); the specific period wins.
        var fixedDays = 0;
        var rangeLeave = 0;
        var halves = 0;
        leaveTokens.forEach(function (token) {
          var daysMatch = /^([\d.]+)\s*天$/.exec(normalize(token.detail));
          if (daysMatch) {
            fixedDays += parseFloat(daysMatch[1]) || 0;
            return;
          }
          var minutes = tokenRange(token.detail);
          if (minutes != null) {
            if (minutes > rangeLeave) rangeLeave = minutes;
          } else if (token.half) {
            halves++;
          }
        });
        if (fixedDays > 0) leave = fixedDays;
        else if (rangeLeave > 0) leave = rangeLeave >= 4 * 60 ? 1 : 0.5;
        else leave = halves > 0 ? Math.min(1, halves * 0.5) : 1;
      }
      if (fact && fact.leave.length) {
        var leaveParts = fact.scheduled.length ? overlapIntervals(fact.leave, fact.scheduled) : fact.leave;
        leave = Math.min(1, unionMinutes(leaveParts) / (shiftMinutes || DAILY_HOURS * 60));
      }
      if (rules.live && leave >= 0.999 && !effective) {
        kind = 'leave';
        tokens = tokens.filter(function (token) {
          return !['missing', 'notClocked', 'absent', 'late', 'early'].includes(token.kind);
        });
      }
      var currentDay = rules.live && raw.date === rules.today;
      var shiftOpen = rules.live && shiftEnd != null &&
        Date.parse(raw.date + 'T00:00:00+08:00') + shiftEnd * 60000 > rules.observedAt;
      var coverage = currentDay ? 'live' : rules.live && !fact ? 'unreported' : 'reported';
      var absence = false;
      if (rules.live) {
        var missingPunch = fact && fact.incompletePunch;
        var plannedWork = (scheduled && kind !== 'noNeedCheck') || kind === 'absent';
        absence = !currentDay && !shiftOpen && plannedWork && !punches.length && !effective && leave < 1;
        tokens = tokens.filter(function (token) {
          return token.kind !== 'notClocked' && (!(currentDay || shiftOpen) || !['absent', 'missing'].includes(token.kind));
        });
        if (currentDay && !punches.length) tokens = [];
        if (absence && !tokens.some(function (token) { return token.kind === 'absent'; })) {
          tokens.push({ label: '缺勤', kind: 'absent', detail: '' });
        } else if (!currentDay && !shiftOpen && missingPunch && punches.length &&
          !tokens.some(function (token) { return token.kind === 'missing'; })) {
          tokens.push({ label: '缺卡', kind: 'missing', detail: '' });
        }
        if (absence) kind = 'absent';
        else if (kind !== 'short') kind = classifyDay(tokens);
      }

      var day = {
        date: raw.date,
        monthDay: raw.monthDay,
        weekdayIndex: raw.weekdayIndex,
        punches: punches,
        tokens: tokens,
        kind: kind,
        present: effective,
        hours: dayHours,
        outingHours: null,
        leaveDays: leave,
        scheduled: scheduled,
        shiftMinutes: shiftMinutes,
        shiftStart: shiftStart,
        shiftEnd: shiftEnd,
        crossDay: crossDayExceeded,
        coverage: coverage,
        sourceWorkday: Boolean(fact && (scheduled || fact.hasResult || fact.leave.length || approvedDuty.length)),
        attendanceKnown: !shiftOpen && (effective || punches.length > 0 || absence || leave > 0),
        accountableDays: 0,
        attendanceCredit: 0,
        leaveCredit: 0,
      };
      person.days.push(day);

      if (rules.live && coverage !== 'reported') return;
      workedTotal += workedMinutes;

      if (effective) person.presentDays++;
      else if (dayHours > 0) person.shortDays++;
      if (kind === 'normal') person.normalDays++;
      var abnormal = kind === 'missing' || kind === 'notClocked' || kind === 'absent' ||
        kind === 'late' || kind === 'early' || kind === 'short' || crossDayExceeded;
      if (abnormal) person.abnormalDays++;
      if (crossDayExceeded) person.crossDayDays++;
      person.leaveDays += leave;
      if (absence) person.notClocked++;

      tokens.forEach(function (token) {
        switch (token.kind) {
          case 'missing': person.missing++; break;
          case 'notClocked': person.notClocked++; break;
          case 'outing': person.outing++; break;
          case 'remedy': person.remedies++; break;
          case 'absent': person.absent++; break;
          case 'late': person.late++; break;
          case 'early': person.early++; break;
          default: break;
        }
      });
      if (punches.some(function (punch) { return OUTING_PATTERN.test(punch.flag); })) person.field++;
    });

    // The roster (排班) decides which days are accountable: a day with a real
    // shift counts, a rest day (no shift / 无需打卡) does not. Reports without
    // schedule data fall back to the Mon–Fri heuristic.
    var hasSchedule = person.days.some(function (day) { return day.scheduled; });
    person.hasSchedule = hasSchedule;
    person.workdays = 0;
    person.presentWorkdays = 0;
    person.leaveWorkdays = 0;
    var expectedMinutes = 0;
    person.days.forEach(function (day) {
      var weekday = day.weekdayIndex !== 0 && day.weekdayIndex !== 6;
      var accountable = rules.live ? weekday && day.sourceWorkday && day.attendanceKnown
        : hasSchedule ? day.scheduled : weekday;
      if (day.coverage !== 'reported' || !accountable || day.kind === 'noNeedCheck') return;
      person.workdays++;
      var present = day.present || (rules.live && day.punches.length > 0);
      if (present) person.presentWorkdays++;
      day.leaveCredit = Math.max(0, Math.min(1, day.leaveDays));
      day.accountableDays = 1 - day.leaveCredit;
      day.attendanceCredit = present ? day.accountableDays : 0;
      person.leaveWorkdays += day.leaveCredit;
      person.accountableDays += day.accountableDays;
      person.attendanceCredit += day.attendanceCredit;
      expectedMinutes += rules.live && day.shiftMinutes ? Math.min(day.shiftMinutes, DAILY_HOURS * 60) : DAILY_HOURS * 60;
    });
    person.absenceDays = Math.max(0, Math.round((person.accountableDays - person.attendanceCredit) * 10) / 10);

    var summary = columns.summary;
    person.department = summary.department != null ? cellAt(matrix, row, summary.department) : '';
    person.expectedHours = summary.expectedHours != null ? toNumber(cellAt(matrix, row, summary.expectedHours)) : null;
    person.actualHours = summary.actualHours != null ? toNumber(cellAt(matrix, row, summary.actualHours)) : null;
    person.inShiftHours = summary.inShiftHours != null ? toNumber(cellAt(matrix, row, summary.inShiftHours)) : null;
    person.outingHours = summary.outingHours != null ? toNumber(cellAt(matrix, row, summary.outingHours)) : null;
    person.reclockCount = summary.reclockCount != null ? toNumber(cellAt(matrix, row, summary.reclockCount)) : null;
    person.overtimeHours = summary.overtimeHours != null ? toNumber(cellAt(matrix, row, summary.overtimeHours)) : null;
    person.workDaysReport = summary.workDaysReport != null ? toNumber(cellAt(matrix, row, summary.workDaysReport)) : null;
    var reportLate = summary.lateCount != null ? toNumber(cellAt(matrix, row, summary.lateCount)) : null;
    var reportEarly = summary.earlyCount != null ? toNumber(cellAt(matrix, row, summary.earlyCount)) : null;
    if (reportLate != null) person.late = Math.max(person.late, reportLate);
    if (reportEarly != null) person.early = Math.max(person.early, reportEarly);

    if (person.expectedHours == null) {
      person.expectedHours = expectedMinutes ? Math.round(expectedMinutes / 6) / 10 : null;
      person.estimatedExpected = person.expectedHours != null;
    }
    if (person.actualHours == null && workedTotal > 0) {
      person.actualHours = Math.round((workedTotal / 60) * 10) / 10;
      person.estimatedHours = true;
    }
    person.rate = person.accountableDays > 0 ? person.attendanceCredit / person.accountableDays : null;

    return person;
  }

  function deriveTokensFromPunches(punches, rules) {
    if (!punches.length) return [];
    if (punches.length === 1) {
      return [{ label: '缺卡', kind: 'missing', detail: '', half: false }];
    }
    var tokens = [];
    var first = punches[0].minutes;
    var last = punches[punches.length - 1].minutes;
    if (last < first) last += 24 * 60;
    if (rules.startMinutes != null && first > rules.startMinutes) {
      tokens.push({ label: '迟到', kind: 'late', detail: '', half: false, minutes: first - rules.startMinutes });
    }
    if (rules.endMinutes != null && last < rules.endMinutes) {
      tokens.push({ label: '早退', kind: 'early', detail: '', half: false, minutes: rules.endMinutes - last });
    }
    if (!tokens.length) tokens.push({ label: '正常', kind: 'normal', detail: '', half: false });
    return tokens;
  }

  function deriveLateTokens(punches, rules, existing) {
    if (punches.length < 2) return [];
    var kinds = existing.map(function (token) { return token.kind; });
    var tokens = [];
    var first = punches[0].minutes;
    var last = punches[punches.length - 1].minutes;
    if (last < first) last += 24 * 60;
    if (rules.startMinutes != null && first > rules.startMinutes && kinds.indexOf('late') < 0) {
      tokens.push({ label: '迟到', kind: 'late', detail: '', half: false, minutes: first - rules.startMinutes });
    }
    if (rules.endMinutes != null && last < rules.endMinutes && kinds.indexOf('early') < 0) {
      tokens.push({ label: '早退', kind: 'early', detail: '', half: false, minutes: rules.endMinutes - last });
    }
    return tokens;
  }

  /* -------------------------------------------------------------- helpers */

  function presentText(person) {
    return formatDays(person.attendanceCredit);
  }

  function rateText(rate) {
    if (rate == null || !isFinite(rate)) return '—';
    return Math.round(rate * 100) + '%';
  }

  function rateTone(rate) {
    if (rate == null || !isFinite(rate)) return '';
    if (rate >= 0.9) return 'good';
    if (rate < 0.5) return 'bad';
    return '';
  }

  function rateColor(rate) {
    if (rate == null || !isFinite(rate)) return 'var(--dsw-alias-state-idle-primary)';
    if (rate >= 0.9) return 'var(--dsw-alias-state-success-primary)';
    if (rate >= 0.6) return 'var(--dsw-alias-brand-primary)';
    if (rate >= 0.4) return 'var(--dsw-alias-state-warn-primary)';
    return 'var(--dsw-alias-state-error-primary)';
  }

  function hoursText(value) {
    if (value == null || !isFinite(value)) return '—';
    return (Math.round(value * 10) / 10).toFixed(1);
  }

  function formatDays(value) {
    if (value == null || !isFinite(value)) return '—';
    return Number.isInteger(value) ? String(value) : (Math.round(value * 10) / 10).toFixed(1);
  }

  function formatSize(bytes) {
    if (!bytes) return '';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function isoDay(date) {
    return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate());
  }

  function todayIso() {
    return isoDay(window.DongboFeishuTeam.beijingCalendarDate());
  }

  function loadRules() {
    try {
      var raw = window.localStorage.getItem('dsh.attendance.rules');
      if (!raw) return DEFAULT_RULES;
      var parsed = JSON.parse(raw);
      var minHours = Number(parsed.minDailyHours);
      return {
        startTime: /^\d{2}:\d{2}$/.test(parsed.startTime) ? parsed.startTime : DEFAULT_RULES.startTime,
        endTime: /^\d{2}:\d{2}$/.test(parsed.endTime) ? parsed.endTime : DEFAULT_RULES.endTime,
        sundayStart: /^\d{2}:\d{2}$/.test(parsed.sundayStart) ? parsed.sundayStart : DEFAULT_RULES.sundayStart,
        crossDayEnd: /^\d{2}:\d{2}$/.test(parsed.crossDayEnd) ? parsed.crossDayEnd : DEFAULT_RULES.crossDayEnd,
        minDailyHours: isFinite(minHours) && minHours >= 0 && minHours <= 24 ? minHours : DEFAULT_RULES.minDailyHours,
        deriveLate: !!parsed.deriveLate,
      };
    } catch (err) {
      return DEFAULT_RULES;
    }
  }

  function saveRules(rules) {
    try {
      window.localStorage.setItem('dsh.attendance.rules', JSON.stringify(rules));
    } catch (err) {
      /* storage may be unavailable; the rules still apply for this session */
    }
  }

  function buildCsv(analysis, t) {
    var headers = [
      t('col.name'),
      t('col.department'),
      t('col.present'),
      t('col.absence'),
      t('col.hours'),
      t('col.rate'),
      t('col.missing'),
      t('col.notClocked'),
      t('col.leave'),
      t('col.outing'),
      t('col.abnormal'),
    ];
    analysis.dates.forEach(function (date) { headers.push(date.monthDay); });
    var lines = [headers];
    analysis.people.forEach(function (person) {
      var line = [
        person.name,
        person.department || '',
        presentText(person),
        String(person.absenceDays),
        hoursText(person.actualHours) + ' / ' + hoursText(person.expectedHours),
        rateText(person.rate),
        String(person.missing),
        String(person.notClocked),
        String(person.leaveDays),
        String(person.outing),
        String(person.abnormalDays),
      ];
      person.days.forEach(function (day) {
        var parts = day.tokens.map(function (token) {
          var label = token.kind === 'other' ? token.label : t('status.' + token.kind);
          return label + (token.detail ? '(' + token.detail + ')' : '');
        });
        if (day.coverage === 'unreported') parts.unshift('飞书未返回记录');
        if (day.kind === 'short') parts.push(t('status.short'));
        if (day.crossDay) parts.push(t('status.crossDay'));
        if (!parts.length && day.punches.length) {
          parts.push(day.punches.map(function (punch) { return punch.time; }).join('-'));
        }
        if (day.hours > 0) parts.push(hoursText(day.hours) + 'h');
        line.push(parts.join('/'));
      });
      lines.push(line);
    });
    return lines.map(function (line) {
      return line.map(function (value) {
        var text = String(value == null ? '' : value);
        if (/^[\s\u0000-\u001f]*[=+@-]/.test(text)) text = "'" + text;
        return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
      }).join(',');
    }).join('\r\n');
  }

  function downloadCsv(text, fileName) {
    var blob = new Blob(['\ufeff' + text], { type: 'text/csv;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    anchor.rel = 'noopener';
    anchor.click();
    window.setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  }

  /* ------------------------------------------------------------- styling */

  var CSS = [
    '.' + PREFIX + '-root{height:100%;min-height:100%;overflow:auto;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.55;}',
    '.' + PREFIX + '-page{max-width:1180px;margin:0 auto;padding:26px 32px 64px;box-sizing:border-box;display:flex;flex-direction:column;gap:16px;}',
    '.' + PREFIX + '-head{display:flex;align-items:flex-start;justify-content:space-between;gap:18px;flex-wrap:wrap;}',
    '.' + PREFIX + '-head-main{display:flex;align-items:flex-start;gap:12px;min-width:0;}',
    '.' + PREFIX + '-brand{width:38px;height:38px;border-radius:11px;flex:none;display:flex;align-items:center;justify-content:center;background:color-mix(in srgb,var(--dsw-alias-brand-primary) 12%,transparent);color:var(--dsw-alias-brand-primary);}',
    '.' + PREFIX + '-brand svg{width:20px;height:20px;}',
    '.' + PREFIX + '-title{font-size:19px;font-weight:600;letter-spacing:-0.01em;margin:0;line-height:1.3;}',
    '.' + PREFIX + '-subtitle{margin:3px 0 0;font-size:12.5px;line-height:1.5;color:var(--dsw-alias-label-secondary);max-width:58ch;}',
    '.' + PREFIX + '-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;}',
    '.' + PREFIX + '-btn{display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 12px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;cursor:pointer;transition:background .12s ease,border-color .12s ease,color .12s ease;}',
    '.' + PREFIX + '-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-border-l2);}',
    '.' + PREFIX + '-btn:focus-visible{outline:2px solid color-mix(in srgb,var(--dsw-alias-brand-primary) 55%,transparent);outline-offset:1px;}',
    '.' + PREFIX + '-btn:disabled{opacity:.55;cursor:default;}',
    '.' + PREFIX + '-btn svg{flex:none;}',
    '.' + PREFIX + '-btn-primary{color:var(--dsw-alias-brand-primary);border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 42%,var(--dsw-alias-border-l1));background:color-mix(in srgb,var(--dsw-alias-brand-primary) 9%,var(--dsw-alias-bg-layer-1));}',
    '.' + PREFIX + '-btn-primary:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-brand-primary) 15%,var(--dsw-alias-bg-layer-1));border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 55%,var(--dsw-alias-border-l1));}',
    '.' + PREFIX + '-meta{display:flex;align-items:center;gap:10px;flex-wrap:wrap;font-size:12px;color:var(--dsw-alias-label-secondary);padding:0 2px;min-height:18px;}',
    '.' + PREFIX + '-meta-item{display:inline-flex;align-items:center;gap:5px;}',
    '.' + PREFIX + '-meta b{font-weight:500;color:var(--dsw-alias-label-primary);}',
    '.' + PREFIX + '-meta-sep{width:1px;height:11px;background:var(--dsw-alias-border-l2);}',
    '.' + PREFIX + '-banner{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 14px;border-radius:10px;font-size:12.5px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);}',
    '.' + PREFIX + '-banner.is-ok{border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 38%,var(--dsw-alias-border-l1));background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 8%,var(--dsw-alias-bg-layer-1));}',
    '.' + PREFIX + '-banner.is-bad{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 40%,var(--dsw-alias-border-l1));background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 8%,var(--dsw-alias-bg-layer-1));}',
    '.' + PREFIX + '-banner-link{color:var(--dsw-alias-brand-primary);font-size:12px;text-decoration:none;border-bottom:1px dashed color-mix(in srgb,var(--dsw-alias-brand-primary) 55%,transparent);white-space:nowrap;}',
    '.' + PREFIX + '-banner-link:hover{border-bottom-style:solid;}',
    '.' + PREFIX + '-drop{border:1px dashed var(--dsw-alias-border-l2);border-radius:16px;background:var(--dsw-alias-bg-layer-1);padding:54px 24px;display:flex;flex-direction:column;align-items:center;gap:10px;text-align:center;transition:border-color .15s ease,background .15s ease;}',
    '.' + PREFIX + '-drop.is-over{border-color:var(--dsw-alias-brand-primary);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 6%,var(--dsw-alias-bg-layer-1));}',
    '.' + PREFIX + '-drop-icon{width:54px;height:54px;border-radius:16px;display:flex;align-items:center;justify-content:center;background:color-mix(in srgb,var(--dsw-alias-brand-primary) 11%,transparent);color:var(--dsw-alias-brand-primary);}',
    '.' + PREFIX + '-drop-title{font-size:15px;font-weight:600;}',
    '.' + PREFIX + '-drop-desc{max-width:52ch;color:var(--dsw-alias-label-secondary);font-size:12.5px;}',
    '.' + PREFIX + '-drop-actions{display:flex;align-items:center;gap:10px;margin-top:8px;}',
    '.' + PREFIX + '-formats{display:flex;gap:6px;margin-top:2px;}',
    '.' + PREFIX + '-chip{display:inline-flex;align-items:center;height:21px;padding:0 8px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);font-size:11px;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2);}',
    '.' + PREFIX + '-note{font-size:11.5px;color:var(--dsw-alias-label-secondary);display:flex;align-items:center;gap:6px;justify-content:center;text-align:center;}',
    '.' + PREFIX + '-card{border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);border-radius:12px;}',
    '.' + PREFIX + '-stats{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:10px;}',
    '@media (max-width:1120px){.' + PREFIX + '-stats{grid-template-columns:repeat(3,minmax(0,1fr));}}',
    '@media (max-width:620px){.' + PREFIX + '-stats{grid-template-columns:repeat(2,minmax(0,1fr));}}',
    '.' + PREFIX + '-stat{padding:12px 14px;display:flex;flex-direction:column;gap:2px;min-width:0;}',
    '.' + PREFIX + '-stat-label{font-size:11.5px;color:var(--dsw-alias-label-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
    '.' + PREFIX + '-stat-value{font-size:22px;font-weight:600;letter-spacing:-0.02em;font-variant-numeric:tabular-nums;line-height:1.25;}',
    '.' + PREFIX + '-stat-value.is-warn{color:var(--dsw-alias-state-warn-primary);}',
    '.' + PREFIX + '-stat-value.is-good{color:var(--dsw-alias-state-success-primary);}',
    '.' + PREFIX + '-stat-value.is-bad{color:var(--dsw-alias-state-error-primary);}',
    '.' + PREFIX + '-stat-unit{font-size:11px;font-weight:400;color:var(--dsw-alias-label-secondary);margin-left:3px;}',
    '.' + PREFIX + '-toolbar{overflow:hidden;}',
    '.' + PREFIX + '-toolbar-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:10px 14px;}',
    '.' + PREFIX + '-toolbar-row + .' + PREFIX + '-toolbar-row{border-top:1px solid var(--dsw-alias-border-l1);}',
    '.' + PREFIX + '-toolbar-group{display:flex;align-items:center;gap:8px;min-width:0;}',
    '.' + PREFIX + '-spacer{flex:1 1 auto;}',
    '.' + PREFIX + '-divider{width:1px;height:16px;background:var(--dsw-alias-border-l1);flex:none;}',
    '.' + PREFIX + '-label{font-size:12px;color:var(--dsw-alias-label-secondary);white-space:nowrap;}',
    '.' + PREFIX + '-hint{font-size:11px;color:var(--dsw-alias-label-secondary);opacity:.85;white-space:nowrap;}',
    '.' + PREFIX + '-hint.is-live{color:var(--dsw-alias-brand-primary);opacity:1;}',
    '.' + PREFIX + '-linkbtn{height:24px;padding:0 7px;border:none;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11.5px;cursor:pointer;}',
    '.' + PREFIX + '-linkbtn:hover{background:color-mix(in srgb,var(--dsw-alias-label-primary) 7%,transparent);color:var(--dsw-alias-label-primary);}',
    '.' + PREFIX + '-linkbtn[aria-pressed=true]{background:color-mix(in srgb,var(--dsw-alias-brand-primary) 13%,transparent);color:var(--dsw-alias-brand-primary);font-weight:600;}',
    '.' + PREFIX + '-linkbtn:focus-visible{outline:2px solid color-mix(in srgb,var(--dsw-alias-brand-primary) 55%,transparent);outline-offset:1px;}',
    '.' + PREFIX + '-input{height:30px;padding:0 9px;border-radius:7px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;min-width:0;box-sizing:border-box;}',
    '.' + PREFIX + '-input:hover{border-color:var(--dsw-alias-border-l2);}',
    '.' + PREFIX + '-input:focus-visible{outline:2px solid color-mix(in srgb,var(--dsw-alias-brand-primary) 45%,transparent);outline-offset:0;border-color:var(--dsw-alias-brand-primary);}',
    '.' + PREFIX + '-input[type=search]{width:170px;}',
    '.' + PREFIX + '-input[type=time]{width:94px;}',
    '.' + PREFIX + '-input[type=date]{width:132px;}',
    '.' + PREFIX + '-input-num{width:58px;text-align:right;}',
    '.' + PREFIX + '-dept{display:inline-block;max-width:132px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary);}',
    '.' + PREFIX + '-switch{position:relative;width:34px;height:20px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);padding:0;cursor:pointer;flex:none;transition:background .15s ease,border-color .15s ease;}',
    '.' + PREFIX + '-switch::after{content:"";position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:var(--dsw-alias-bg-base);box-shadow:0 1px 2px rgba(0,0,0,.22);transition:transform .15s ease;}',
    '.' + PREFIX + '-switch[aria-checked=true]{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary);}',
    '.' + PREFIX + '-switch[aria-checked=true]::after{transform:translateX(14px);}',
    '.' + PREFIX + '-switch:focus-visible{outline:2px solid color-mix(in srgb,var(--dsw-alias-brand-primary) 55%,transparent);outline-offset:2px;}',
    '.' + PREFIX + '-switchwrap{display:flex;align-items:center;gap:8px;cursor:pointer;user-select:none;}',
    '.' + PREFIX + '-tablecard{overflow:hidden;}',
    '.' + PREFIX + '-tablewrap{overflow-x:auto;}',
    '.' + PREFIX + '-table{width:100%;border-collapse:separate;border-spacing:0;font-size:12.5px;min-width:1020px;}',
    '.' + PREFIX + '-table th{text-align:left;font-weight:500;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2);padding:0;white-space:nowrap;border-bottom:1px solid var(--dsw-alias-border-l1);}',
    '.' + PREFIX + '-table th:first-child{border-top-left-radius:11px;}',
    '.' + PREFIX + '-table th:last-child{border-top-right-radius:11px;}',
    '.' + PREFIX + '-table td{height:46px;padding:0 12px;border-top:1px solid var(--dsw-alias-border-l1);white-space:nowrap;vertical-align:middle;}',
    '.' + PREFIX + '-table td:first-child{padding-left:14px;}',
    '.' + PREFIX + '-table td:last-child{padding-right:16px;}',
    '.' + PREFIX + '-table tbody tr:first-child td{border-top:none;}',
    '.' + PREFIX + '-table tbody tr:nth-child(even) td{background:color-mix(in srgb,var(--dsw-alias-label-primary) 1.8%,transparent);}',
    '.' + PREFIX + '-table tbody tr:hover td{background:color-mix(in srgb,var(--dsw-alias-label-primary) 3.5%,transparent);}',
    '.' + PREFIX + '-sort{display:inline-flex;align-items:center;gap:4px;height:44px;padding:0 12px;background:none;border:none;color:inherit;font:inherit;cursor:pointer;white-space:nowrap;}',
    '.' + PREFIX + '-sort:hover{color:var(--dsw-alias-label-primary);}',
    '.' + PREFIX + '-sort:focus-visible{outline:2px solid color-mix(in srgb,var(--dsw-alias-brand-primary) 55%,transparent);outline-offset:-2px;border-radius:6px;}',
    '.' + PREFIX + '-sort-mark{font-size:9px;color:var(--dsw-alias-brand-primary);}',
    '.' + PREFIX + '-num{text-align:right;font-variant-numeric:tabular-nums;}',
    '.' + PREFIX + '-table th.' + PREFIX + '-num .' + PREFIX + '-sort{width:100%;justify-content:flex-end;}',
    '.' + PREFIX + '-namecell{display:flex;align-items:center;gap:6px;}',
    '.' + PREFIX + '-caret{display:flex;align-items:center;gap:8px;text-align:left;width:100%;min-height:34px;padding:3px 6px;border:none;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;font:inherit;}',
    '.' + PREFIX + '-caret:hover{background:color-mix(in srgb,var(--dsw-alias-label-primary) 8%,transparent);color:var(--dsw-alias-label-primary);}',
    '.' + PREFIX + '-caret svg{flex:none;transition:transform .15s ease;}',
    '.' + PREFIX + '-caret.is-open svg{transform:rotate(90deg);}',
    '.' + PREFIX + '-caret:focus-visible{outline:2px solid color-mix(in srgb,var(--dsw-alias-brand-primary) 55%,transparent);outline-offset:1px;}',
    '.' + PREFIX + '-person{font-weight:500;max-width:132px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:inline-block;vertical-align:middle;}',
    '.' + PREFIX + '-rate{display:flex;align-items:center;gap:8px;justify-content:flex-end;}',
    '.' + PREFIX + '-bar{position:relative;width:56px;height:6px;border-radius:999px;background:color-mix(in srgb,var(--dsw-alias-label-secondary) 20%,transparent);overflow:hidden;flex:none;}',
    '.' + PREFIX + '-bar-fill{position:absolute;top:0;bottom:0;left:0;border-radius:999px;background:var(--dsw-alias-brand-primary);}',
    '.' + PREFIX + '-bar-fill.is-good{background:var(--dsw-alias-state-success-primary);}',
    '.' + PREFIX + '-bar-fill.is-mid{background:var(--dsw-alias-state-warn-primary);}',
    '.' + PREFIX + '-bar-fill.is-low{background:var(--dsw-alias-state-error-primary);}',
    '.' + PREFIX + '-rate-text{font-variant-numeric:tabular-nums;min-width:34px;text-align:right;font-weight:500;}',
    '.' + PREFIX + '-hours{color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums;}',
    '.' + PREFIX + '-hours b{color:var(--dsw-alias-label-primary);font-weight:500;}',
    '.' + PREFIX + '-est{margin-left:4px;font-size:10.5px;color:var(--dsw-alias-label-secondary);border:1px solid var(--dsw-alias-border-l1);border-radius:4px;padding:0 3px;vertical-align:1px;}',
    '.' + PREFIX + '-badge{display:inline-flex;align-items:center;justify-content:center;min-width:22px;height:20px;padding:0 7px;border-radius:6px;font-size:11.5px;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary);background:color-mix(in srgb,var(--dsw-alias-label-secondary) 11%,transparent);}',
    '.' + PREFIX + '-badge.is-issue{color:var(--dsw-alias-state-warn-primary);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 14%,transparent);}',
    '.' + PREFIX + '-badge.is-zero{background:transparent;opacity:.45;}',
    '.' + PREFIX + '-detailcell{padding:0 !important;height:auto !important;background:color-mix(in srgb,var(--dsw-alias-label-primary) 2.2%,transparent);}',
    '.' + PREFIX + '-detailbox{padding:12px 14px 14px;border-top:1px solid var(--dsw-alias-border-l1);}',
    '.' + PREFIX + '-detailhead{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:9px;font-size:11.5px;color:var(--dsw-alias-label-secondary);}',
    '.' + PREFIX + '-days{display:grid;grid-template-columns:repeat(auto-fill,minmax(136px,1fr));gap:8px;}',
    '.' + PREFIX + '-day{border:1px solid var(--dsw-alias-border-l1);border-radius:9px;padding:8px 9px;background:var(--dsw-alias-bg-layer-1);display:flex;flex-direction:column;gap:5px;}',
    '.' + PREFIX + '-day.is-issue{border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 42%,var(--dsw-alias-border-l1));}',
    '.' + PREFIX + '-day.is-leave{border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 38%,var(--dsw-alias-border-l1));}',
    '.' + PREFIX + '-day-head{display:flex;align-items:baseline;justify-content:space-between;gap:6px;}',
    '.' + PREFIX + '-day-date{font-size:12.5px;font-weight:600;font-variant-numeric:tabular-nums;}',
    '.' + PREFIX + '-day-week{font-size:10.5px;color:var(--dsw-alias-label-secondary);}',
    '.' + PREFIX + '-day-times{font-size:11.5px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums;min-height:17px;}',
    '.' + PREFIX + '-day-tags{display:flex;flex-wrap:wrap;gap:4px;}',
    '.' + PREFIX + '-tag{display:inline-flex;align-items:center;gap:3px;height:18px;padding:0 6px;border-radius:5px;font-size:10.5px;background:color-mix(in srgb,var(--dsw-alias-label-secondary) 11%,transparent);color:var(--dsw-alias-label-secondary);}',
    '.' + PREFIX + '-tag.is-normal{color:var(--dsw-alias-state-success-primary);background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 12%,transparent);}',
    '.' + PREFIX + '-tag.is-missing,.' + PREFIX + '-tag.is-notClocked,.' + PREFIX + '-tag.is-absent{color:var(--dsw-alias-state-warn-primary);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 14%,transparent);}',
    '.' + PREFIX + '-tag.is-leave{color:var(--dsw-alias-state-success-primary);background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 11%,transparent);}',
    '.' + PREFIX + '-tag.is-outing{color:var(--dsw-alias-brand-primary);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 11%,transparent);}',
    '.' + PREFIX + '-tag.is-late,.' + PREFIX + '-tag.is-early{color:var(--dsw-alias-state-error-primary);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 12%,transparent);}',
    '.' + PREFIX + '-tag.is-short{color:var(--dsw-alias-state-warn-primary);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 14%,transparent);}',
    '.' + PREFIX + '-tag.is-crossDay{color:var(--dsw-alias-state-error-primary);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 12%,transparent);}',
    '.' + PREFIX + '-tag.is-remedy{color:var(--dsw-alias-brand-primary);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 12%,transparent);}',
    '.' + PREFIX + '-tag.is-overtime{color:var(--dsw-alias-brand-primary);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 9%,transparent);border:1px solid color-mix(in srgb,var(--dsw-alias-brand-primary) 22%,transparent);}',
    '.' + PREFIX + '-tag.is-noNeedCheck{opacity:.7;}',
    '.' + PREFIX + '-emptyrow td{height:92px;text-align:center;color:var(--dsw-alias-label-secondary);}',
    '.' + PREFIX + '-emptyrow small{display:block;font-size:11.5px;margin-top:4px;opacity:.85;}',
    '.' + PREFIX + '-error{padding:13px 15px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-error-primary) 42%,var(--dsw-alias-border-l1));background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 7%,var(--dsw-alias-bg-layer-1));border-radius:12px;display:flex;gap:10px;align-items:flex-start;}',
    '.' + PREFIX + '-error svg{color:var(--dsw-alias-state-error-primary);flex:none;margin-top:1px;}',
    '.' + PREFIX + '-error-title{font-weight:600;margin-bottom:2px;}',
    '.' + PREFIX + '-error-detail{font-size:12px;color:var(--dsw-alias-label-secondary);word-break:break-word;}',
    '@media (max-width:760px){.' + PREFIX + '-page{padding:18px 16px 40px;}.' + PREFIX + '-input[type=search]{width:118px;}.' + PREFIX + '-input[type=date]{width:122px;}}',

    /* ---------------------------------------------------------- layout v2 */
    '.' + PREFIX + '-page{max-width:1240px;padding:26px 34px 72px;gap:18px;}',
    '.' + PREFIX + '-eyebrow{display:inline-flex;align-items:center;gap:6px;font-size:11px;font-weight:600;letter-spacing:.1em;color:var(--dsw-alias-brand-primary);margin-bottom:3px;}',
    '.' + PREFIX + '-title{font-size:22px;}',
    '.' + PREFIX + '-subtitle{font-size:13px;max-width:64ch;}',
    '.' + PREFIX + '-meta{gap:8px;min-height:22px;}',
    '.' + PREFIX + '-meta-item{padding:3px 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:999px;background:var(--dsw-alias-bg-layer-1);font-size:11.5px;}',
    '.' + PREFIX + '-meta-sep{display:none;}',
    '.' + PREFIX + '-overview{display:grid;grid-template-columns:minmax(220px,262px) minmax(0,1fr);gap:12px;align-items:stretch;}',
    '@media (max-width:900px){.' + PREFIX + '-overview{grid-template-columns:1fr;}}',
    '.' + PREFIX + '-hero{position:relative;display:flex;align-items:center;gap:16px;padding:18px 18px 16px;border-radius:14px;border:1px solid color-mix(in srgb,var(--dsw-alias-brand-primary) 18%,var(--dsw-alias-border-l1));background:color-mix(in srgb,var(--dsw-alias-brand-primary) 7%,var(--dsw-alias-bg-layer-1));overflow:hidden;}',
    '.' + PREFIX + '-hero-main{display:flex;flex-direction:column;gap:3px;min-width:0;}',
    '.' + PREFIX + '-hero-label{font-size:11.5px;color:var(--dsw-alias-label-secondary);}',
    '.' + PREFIX + '-hero-value{font-size:30px;font-weight:600;letter-spacing:-.03em;line-height:1.1;font-variant-numeric:tabular-nums;}',
    '.' + PREFIX + '-hero-sub{font-size:11.5px;color:var(--dsw-alias-label-secondary);}',
    '.' + PREFIX + '-donut{flex:none;}',
    '.' + PREFIX + '-mini-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(118px,1fr));gap:10px;}',
    '.' + PREFIX + '-mini{padding:12px 14px;display:flex;flex-direction:column;gap:7px;min-width:0;border-radius:12px;}',
    '.' + PREFIX + '-mini-top{display:flex;align-items:center;gap:6px;font-size:11.5px;color:var(--dsw-alias-label-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
    '.' + PREFIX + '-mini-dot{width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-label-secondary);opacity:.5;flex:none;}',
    '.' + PREFIX + '-mini-value{font-size:20px;font-weight:600;letter-spacing:-.02em;font-variant-numeric:tabular-nums;line-height:1.2;}',
    '.' + PREFIX + '-mini.is-warn .' + PREFIX + '-mini-dot{background:var(--dsw-alias-state-warn-primary);opacity:1;}',
    '.' + PREFIX + '-mini.is-warn .' + PREFIX + '-mini-value{color:var(--dsw-alias-state-warn-primary);}',
    '.' + PREFIX + '-mini.is-bad .' + PREFIX + '-mini-dot{background:var(--dsw-alias-state-error-primary);opacity:1;}',
    '.' + PREFIX + '-mini.is-bad .' + PREFIX + '-mini-value{color:var(--dsw-alias-state-error-primary);}',
    '.' + PREFIX + '-mini.is-good .' + PREFIX + '-mini-dot{background:var(--dsw-alias-state-success-primary);opacity:1;}',
    '.' + PREFIX + '-trend{padding:12px 14px 10px;}',
    '.' + PREFIX + '-trend-head{display:flex;align-items:baseline;justify-content:space-between;gap:10px;margin-bottom:10px;}',
    '.' + PREFIX + '-trend-title{font-size:12px;font-weight:600;}',
    '.' + PREFIX + '-trend-sub{font-size:11px;color:var(--dsw-alias-label-secondary);}',
    '.' + PREFIX + '-trend-bars{display:flex;align-items:flex-end;gap:6px;min-height:84px;padding-top:4px;}',
    '.' + PREFIX + '-trend-col{position:relative;}',
    '.' + PREFIX + '-trend-col:hover{ z-index:4;}',
    '.' + PREFIX + '-trend-tip{position:absolute;left:50%;bottom:100%;transform:translate(-50%,-2px);display:flex;flex-direction:column;gap:1px;padding:6px 9px;border-radius:8px;background:color-mix(in srgb,var(--dsw-alias-label-primary) 92%,transparent);color:var(--dsw-alias-bg-layer-1);font-size:11px;line-height:1.35;white-space:nowrap;opacity:0;pointer-events:none;transition:opacity .12s ease,transform .12s ease;box-shadow:0 8px 20px rgba(0,0,0,.18);z-index:5;}',
    '.' + PREFIX + '-trend-col:hover .' + PREFIX + '-trend-tip{opacity:1;transform:translate(-50%,-8px);}',
    '.' + PREFIX + '-trend-tip-day{font-size:10px;opacity:.75;}',
    '.' + PREFIX + '-trend-tip-value{font-size:12px;font-weight:600;}',
    '.' + PREFIX + '-trend-tip-rate{font-size:10.5px;opacity:.85;}',
    '.' + PREFIX + '-trend-col:first-child .' + PREFIX + '-trend-tip{left:0;transform:translate(0,-2px);}',
    '.' + PREFIX + '-trend-col:first-child:hover .' + PREFIX + '-trend-tip{transform:translate(0,-8px);}',
    '.' + PREFIX + '-trend-col:last-child .' + PREFIX + '-trend-tip{left:auto;right:0;transform:translate(0,-2px);}',
    '.' + PREFIX + '-trend-col:last-child:hover .' + PREFIX + '-trend-tip{transform:translate(0,-8px);}',
    '.' + PREFIX + '-trend-col{flex:1 1 0;min-width:0;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;gap:6px;height:100%;}',
    '.' + PREFIX + '-trend-track{width:100%;max-width:30px;flex:0 0 44px;display:flex;align-items:flex-end;border-radius:6px;background:color-mix(in srgb,var(--dsw-alias-label-secondary) 10%,transparent);overflow:hidden;}',
    '.' + PREFIX + '-trend-bar{width:100%;border-radius:6px 6px 0 0;background:var(--dsw-alias-brand-primary);min-height:3px;}',
    '.' + PREFIX + '-trend-bar.is-good{background:var(--dsw-alias-state-success-primary);}',
    '.' + PREFIX + '-trend-bar.is-mid{background:var(--dsw-alias-state-warn-primary);}',
    '.' + PREFIX + '-trend-bar.is-low{background:var(--dsw-alias-state-error-primary);}',
    '.' + PREFIX + '-trend-label{font-size:10px;color:var(--dsw-alias-label-secondary);white-space:nowrap;font-variant-numeric:tabular-nums;max-width:100%;overflow:hidden;}',
    '.' + PREFIX + '-panel{overflow:hidden;}',
    '.' + PREFIX + '-panel-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:11px 14px;border-bottom:1px solid var(--dsw-alias-border-l1);}',
    '.' + PREFIX + '-panel-title{font-size:12.5px;font-weight:600;margin-right:2px;}',
    '.' + PREFIX + '-rules-toggle{margin-left:auto;}',
    '.' + PREFIX + '-rules-box{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:11px 14px;border-bottom:1px solid var(--dsw-alias-border-l1);background:color-mix(in srgb,var(--dsw-alias-label-primary) 2%,var(--dsw-alias-bg-layer-1));}',
    '.' + PREFIX + '-tablewrap{max-height:calc(100vh - 350px);}',
    '.' + PREFIX + '-table{min-width:0;}',
    '.' + PREFIX + '-table.is-wide{min-width:1040px;}',
    '.' + PREFIX + '-table th:nth-child(1){width:19%;}',
    '.' + PREFIX + '-table th:nth-child(2){width:13%;}',
    '.' + PREFIX + '-table th:nth-child(3){width:11%;}',
    '.' + PREFIX + '-table th:nth-child(4){width:11%;}',
    '.' + PREFIX + '-table th:nth-child(5){width:17%;}',
    '.' + PREFIX + '-table th{position:sticky;top:0;z-index:2;}',
    '.' + PREFIX + '-table th:first-child .' + PREFIX + '-sort{padding-left:14px;}',
    '.' + PREFIX + '-table td{height:48px;}',
    '.' + PREFIX + '-row.is-issue td:first-child{box-shadow:inset 3px 0 0 color-mix(in srgb,var(--dsw-alias-state-warn-primary) 75%,transparent);}',
    '.' + PREFIX + '-row.is-bad td:first-child{box-shadow:inset 3px 0 0 color-mix(in srgb,var(--dsw-alias-state-error-primary) 75%,transparent);}',
    '.' + PREFIX + '-namecell .' + PREFIX + '-person{max-width:150px;}',
    '.' + PREFIX + '-note{margin-top:2px;}',
  ].join('\n');

  /* --------------------------------------------------------------- icons */

  /**
   * Icons get explicit inline width/height: the host stylesheet sizes `svg`
   * elements, so attribute-only sizing lets a sidebar icon stretch to its
   * container.
   */
  function svgIcon(size, strokeWidth, children) {
    var props = {
      width: size,
      height: size,
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: strokeWidth,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      preserveAspectRatio: 'xMidYMid meet',
      style: {
        width: size + 'px',
        height: size + 'px',
        maxWidth: size + 'px',
        maxHeight: size + 'px',
        display: 'block',
        flex: 'none',
      },
      'aria-hidden': true,
      focusable: 'false',
    };
    return React.createElement.apply(null, ['svg', props].concat(children));
  }

  function CalendarCheckIcon(props) {
    var size = (props && props.size) || 20;
    return svgIcon(size, 1.6, [
      React.createElement('rect', { key: 'box', x: 3.5, y: 4.5, width: 17, height: 16, rx: 3 }),
      React.createElement('path', { key: 'rings', d: 'M8 3v3M16 3v3M3.5 9.5h17' }),
      React.createElement('path', { key: 'tick', d: 'M8.6 14.4l2.1 2.1 4.4-4.9' }),
    ]);
  }

  function UploadIcon(props) {
    var size = (props && props.size) || 24;
    return svgIcon(size, 1.6, [
      React.createElement('path', { key: 'a', d: 'M12 16V4' }),
      React.createElement('path', { key: 'b', d: 'M7.5 8.5L12 4l4.5 4.5' }),
      React.createElement('path', { key: 'c', d: 'M4 15v3.5A2.5 2.5 0 0 0 6.5 21h11a2.5 2.5 0 0 0 2.5-2.5V15' }),
    ]);
  }

  function DownloadIcon() {
    return svgIcon(15, 1.8, [
      React.createElement('path', { key: 'a', d: 'M12 4v11' }),
      React.createElement('path', { key: 'b', d: 'M7.5 10.5L12 15l4.5-4.5' }),
      React.createElement('path', { key: 'c', d: 'M4.5 19.5h15' }),
    ]);
  }

  function ChevronIcon() {
    return svgIcon(12, 2.2, [React.createElement('path', { key: 'a', d: 'M9 5l7 7-7 7' })]);
  }

  function CloudSyncIcon(props) {
    var size = (props && props.size) || 15;
    return svgIcon(size, 1.7, [
      React.createElement('path', { key: 'a', d: 'M7 18h10a4 4 0 0 0 .6-7.96A6 6 0 0 0 6.1 9.2 4.4 4.4 0 0 0 7 18z' }),
      React.createElement('path', { key: 'b', d: 'M12 10.5v4.5M10 13l2-2.5 2 2.5' }),
    ]);
  }

  function ShareIcon(props) {
    var size = (props && props.size) || 15;
    return svgIcon(size, 1.7, [
      React.createElement('path', { key: 'a', d: 'M14 4h6v6' }),
      React.createElement('path', { key: 'b', d: 'M20 4l-9 9' }),
      React.createElement('path', { key: 'c', d: 'M18 14v4.5A2.5 2.5 0 0 1 15.5 21h-9A2.5 2.5 0 0 1 4 18.5v-9A2.5 2.5 0 0 1 6.5 7H11' }),
    ]);
  }

  function AlertIcon() {
    return svgIcon(16, 1.8, [
      React.createElement('circle', { key: 'a', cx: 12, cy: 12, r: 9 }),
      React.createElement('path', { key: 'b', d: 'M12 7.5v5.5M12 16.4v.2' }),
    ]);
  }

  /* ------------------------------------------------------------- the page */

  function createPage(t, locale) {
    function errorText(err) {
      var code = err && err.message;
      if (code === 'ATT_EMPTY_REPORT') return t('error.emptyReport');
      if (code === 'ATT_NO_NAME') return t('error.noName');
      if (code === 'ATT_NO_DATES') return t('error.noDates');
      if (code === 'ATT_NO_PEOPLE') return t('error.noPeople');
      if (code === 'ATT_FUTURE_ONLY') return t('error.futureRange');
      return t('error.parse') + (code || String(err));
    }

    function AttendancePage(props) {
      var permissions = props.permissions;
      var tickState = React.useState(0);
      React.useEffect(function () {
        return locale.subscribe(function () {
          tickState[1](function (value) { return value + 1; });
        });
      }, []);

      var reportState = React.useState(null);
      var report = reportState[0];
      var setReport = reportState[1];
      var busyState = React.useState(false);
      var busy = busyState[0];
      var setBusy = busyState[1];
      var errorState = React.useState(null);
      var error = errorState[0];
      var setError = errorState[1];
      var errorOriginState = React.useState('file');
      var errorOrigin = errorOriginState[0];
      var setErrorOrigin = errorOriginState[1];
      var rulesState = React.useState(loadRules);
      var rules = rulesState[0];
      var setRules = rulesState[1];
      var queryState = React.useState('');
      var query = queryState[0];
      var setQuery = queryState[1];
      var onlyAbnormalState = React.useState(false);
      var onlyAbnormal = onlyAbnormalState[0];
      var setOnlyAbnormal = onlyAbnormalState[1];
      var sortState = React.useState({ key: 'hours', dir: -1 });
      var sort = sortState[0];
      var setSort = sortState[1];
      var expandedState = React.useState({});
      var expanded = expandedState[0];
      var setExpanded = expandedState[1];
      var dragState = React.useState(false);
      var dragging = dragState[0];
      var setDragging = dragState[1];
      var rangeState = window.DongboFeishuTeam.useDateRange();
      var syncFrom = rangeState.range.from;
      var syncTo = rangeState.range.to;
      var syncKey = syncFrom + '~' + syncTo;
      var validRange = Boolean(syncFrom && syncTo && syncFrom <= syncTo && syncTo <= rangeState.today);
      var syncingState = React.useState(false);
      var syncing = syncingState[0];
      var setSyncing = syncingState[1];
      var publishingState = React.useState(false);
      var publishing = publishingState[0];
      var setPublishing = publishingState[1];
      var rulesOpenState = React.useState(false);
      var rulesOpen = rulesOpenState[0];
      var setRulesOpen = rulesOpenState[1];
      var moreColumnsState = React.useState(false);
      var moreColumns = moreColumnsState[0];
      var setMoreColumns = moreColumnsState[1];
      var shareState = React.useState(null);
      var share = shareState[0];
      var setShare = shareState[1];
      var inputRef = React.useRef(null);
      var pendingRef = React.useRef(null);
      var selectedRangeRef = React.useRef(syncKey);
      selectedRangeRef.current = syncKey;

      React.useEffect(function () {
        saveRules(rules);
      }, [rules.startTime, rules.endTime, rules.sundayStart, rules.crossDayEnd, rules.minDailyHours, rules.deriveLate]);

      React.useEffect(function () {
        if (!validRange || (report && report.source !== 'feishu') || busy) return undefined;
        if (report && report.rangeKey === syncKey) return undefined;
        var timer = window.setTimeout(function () {
          syncFromFeishu(false);
        }, report ? 450 : 0);
        return function () { window.clearTimeout(timer); };
      }, [syncKey, validRange, report, busy]);

      React.useEffect(function () {
        return function () { pendingRef.current = null; };
      }, []);
      window.DongboFeishuTeam.useVisibleRefresh(function () {
        if (!busy && !publishing && validRange && (!report || (report.source === 'feishu' &&
          (report.rangeKey !== syncKey || Date.now() - (Date.parse(report.pulledAt) || 0) >= 30_000)))) {
          syncFromFeishu(false);
        }
      }, !report || report.source === 'feishu', 60_000);

      function ingest(file) {
        if (!file || !permissions.importExport) return;
        setErrorOrigin('file');
        if (file.size > 20 * 1024 * 1024) {
          setError(t('upload.tooBig'));
          return;
        }
        pendingRef.current = null;
        setSyncing(false);
        setBusy(true);
        setError(null);
        var lower = String(file.name || '').toLowerCase();
        var isXlsx = /\.(xlsx|xlsm)$/.test(lower);
        file.arrayBuffer().then(function (buffer) {
          if (isXlsx) return parseXlsx(new Uint8Array(buffer));
          return parseDelimited(decodeText(new Uint8Array(buffer)));
        }).then(function (parsed) {
          setReport({
            name: file.name,
            size: file.size,
            matrix: parsed.matrix,
            sheetName: parsed.sheetName,
          });
          setShare(null);
          setExpanded({});
        }).catch(function (err) {
          setReport(null);
          setError(errorText(err));
        }).then(function () {
          setBusy(false);
        });
      }

      function chooseFile() {
        if (!permissions.importExport) return;
        if (inputRef.current) inputRef.current.click();
      }

      function onDrop(event) {
        event.preventDefault();
        setDragging(false);
        var files = event.dataTransfer && event.dataTransfer.files;
        if (files && files.length) ingest(files[0]);
      }

      function syncFromFeishu(force) {
        setErrorOrigin('sync');
        if (pendingRef.current && pendingRef.current.key === syncKey) return;
        if (!validRange) {
          setError(t('error.range'));
          return;
        }
        var pending = { key: syncKey };
        pendingRef.current = pending;
        function isCurrent() { return pendingRef.current === pending && selectedRangeRef.current === pending.key; }
        setSyncing(true);
        setError(null);
        window.DongboFeishuTeam.request('attendance/?' + new URLSearchParams({
          from: syncFrom, to: syncTo, preset: rangeState.preset, fresh: force ? '1' : '0',
        })).then(function (body) {
          if (!isCurrent()) return;
          if (!body || body.ok !== true) {
            var detail = (body && body.error) || {};
            var message = detail.message || t('sync.failed');
            if (detail.denied) message = t('sync.permission') + message;
            if (detail.network) message = t('sync.network');
            throw new Error(message);
          }
          if (!body.matrix || body.matrix.length < 3) throw new Error(t('sync.empty'));
          var meta = body.meta || {};
          setReport({
            name: t('sync.source') + ' · ' + (meta.from || syncFrom) + ' ~ ' + (meta.to || syncTo),
            size: 0,
            sheetName: 'Feishu',
            matrix: body.matrix,
            facts: body.facts,
            personKeys: body.personKeys,
            coverage: meta,
            source: 'feishu',
            rangeKey: (meta.from || syncFrom) + '~' + (meta.to || syncTo),
            pulledAt: meta.pulledAt || null,
          });
          setShare(null);
        }).catch(function (err) {
          if (!isCurrent()) return;
          var message = (err && err.message) || String(err);
          if (err && err.notReady) message = t('sync.notReady');
          else if (/Failed to fetch|Load failed|NetworkError|Unexpected token/i.test(message)) message = t('sync.notReady');
          setError(message);
        }).finally(function () {
          if (pendingRef.current === pending) {
            pendingRef.current = null;
            setSyncing(false);
          }
        });
      }

      function publishToFeishu() {
        if (publishing || !canPublish) return;
        var dates = analysis.publishedDates;
        if (!dates.length) {
          setShare({ ok: false, message: t('sync.empty') });
          return;
        }
        var from = dates[0].date;
        var to = dates[dates.length - 1].date;
        var rows = analysis.people.map(function (person) {
          return {
            name: person.name,
            department: person.department || '',
            present: person.attendanceCredit,
            absence: person.absenceDays,
            hours: person.actualHours == null ? 0 : person.actualHours,
            rate: person.rate,
            missing: person.missing,
            remedies: person.remedies,
            outing: person.outing,
            leave: person.leaveDays,
          };
        });
        setPublishing(true);
        setShare(null);
        var payload = { from: from, to: to, rows: rows };
        window.DongboFeishuTeam.request('attendance/publish-preview/', {
          method: 'POST', body: payload,
        }).then(function (preview) {
          var message = '发布到飞书将覆盖目标表中的旧记录。\n' +
            '目标表：' + preview.title + '\n统计日期：' + preview.from + ' 至 ' + preview.to +
            '\n发布人数：' + preview.count + '\n将替换记录：' + preview.previous_count + ' 条';
          if (!window.confirm(message)) return null;
          return window.DongboFeishuTeam.request('attendance/publish/', {
            method: 'POST', body: Object.assign({}, payload, { confirmation: preview.confirmation }), retry: false,
          });
        }).then(function (body) {
          if (body === null) return;
          if (!body || body.ok !== true) {
            var detail = (body && body.error) || {};
            var message = detail.message || '';
            if (detail.denied) message = t('sync.permission') + message;
            if (detail.network) message = t('sync.network');
            throw new Error(message || t('publish.failed'));
          }
          setShare({ ok: true, count: body.count, url: body.url || '' });
        }).catch(function (err) {
          var message = (err && err.message) || String(err);
          if (err && err.notReady) message = t('sync.notReady');
          else if (/Failed to fetch|Load failed|NetworkError|Unexpected token/i.test(message)) message = t('sync.notReady');
          setShare({ ok: false, message: message });
        }).then(function () {
          setPublishing(false);
        });
      }

      function toggleRow(key) {
        setExpanded(function (current) {
          var next = Object.assign({}, current);
          if (current[key]) delete next[key];
          else next[key] = true;
          return next;
        });
      }

      function changeSort(key) {
        setSort(function (current) {
          if (current.key === key) return { key: key, dir: current.dir === 1 ? -1 : 1 };
          return { key: key, dir: key === 'name' ? 1 : -1 };
        });
      }

      function sortValue(person, key) {
        switch (key) {
          case 'name': return person.name;
          case 'department': return person.department || '';
          case 'present': return person.presentWorkdays;
          case 'absence': return person.absenceDays;
          case 'hours': return person.actualHours == null ? -1 : person.actualHours;
          case 'rate': return person.rate == null ? -1 : person.rate;
          case 'missing': return person.missing;
          case 'notClocked': return person.notClocked;
          case 'leave': return person.leaveDays;
          case 'outing': return person.outing;
          case 'abnormal': return person.abnormalDays;
          default: return 0;
        }
      }

      var analysis = null;
      var layoutError = null;
      if (report) {
        try {
          analysis = buildModel(report.matrix, Object.assign({}, rules, {
            today: rangeState.today,
            pulledAt: report.pulledAt,
            liveFacts: report.facts,
            personKeys: report.personKeys,
          }));
        } catch (err) {
          layoutError = err;
        }
      }

      var isFeishu = report && report.source === 'feishu';
      var coverage = report && report.coverage;
      var settled = analysis && analysis.publishedDates;
      var canPublish = analysis && settled.length && permissions.publish &&
        (!isFeishu || (report.rangeKey === syncKey && !error && !syncing && !coverage.unavailablePeople &&
          (!Array.isArray(coverage.coveredDays) || coverage.coveredDays.some(function (date) { return date < rangeState.today; }))));

      var filtered = analysis ? analysis.people.filter(function (person) {
        if (query && person.name.toLowerCase().indexOf(query.trim().toLowerCase()) < 0) return false;
        if (onlyAbnormal && person.abnormalDays <= 0) return false;
        return true;
      }) : [];

      if (analysis && sort.key !== 'order') {
        filtered.sort(function (a, b) {
          var left = sortValue(a, sort.key);
          var right = sortValue(b, sort.key);
          if (left === right) return 0;
          if (typeof left === 'string') return left.localeCompare(String(right), 'zh-Hans-CN') * sort.dir;
          return (left < right ? -1 : 1) * sort.dir;
        });
      }

      function miniCard(label, value, tone, key) {
        return React.createElement('div', {
          className: PREFIX + '-card ' + PREFIX + '-mini' + (tone ? ' is-' + tone : ''),
          key: key,
        },
        React.createElement('span', { className: PREFIX + '-mini-top' },
          React.createElement('span', { className: PREFIX + '-mini-dot' }), label),
        React.createElement('span', { className: PREFIX + '-mini-value' }, value));
      }

      function headCell(label, key, numeric) {
        var active = sort.key === key;
        return React.createElement('th', {
          key: key,
          scope: 'col',
          className: numeric ? PREFIX + '-num' : undefined,
          'aria-sort': active ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none',
        }, React.createElement('button', {
          type: 'button', className: PREFIX + '-sort', onClick: function () { changeSort(key); },
        }, label, active ? React.createElement('span', { className: PREFIX + '-sort-mark' }, sort.dir === 1 ? '▲' : '▼') : null));
      }

      function badgeCell(value, issue) {
        var numeric = typeof value === 'number' ? value : 0;
        var text = typeof value === 'number' ? String(Math.round(value * 10) / 10) : String(value);
        var className = PREFIX + '-badge' + (issue && numeric > 0 ? ' is-issue' : '') + (numeric === 0 ? ' is-zero' : '');
        return React.createElement('td', { className: PREFIX + '-num' },
          React.createElement('span', { className: className }, text));
      }

      function renderTag(token, index) {
        var label = token.kind === 'other' || token.kind === 'remedy' ? token.label : t('status.' + token.kind);
        var detail = token.detail || (token.minutes != null ? token.minutes + t('unit.minutes') : '');
        return React.createElement('span', { key: label + index, className: PREFIX + '-tag is-' + token.kind },
          label, detail ? React.createElement('span', null, detail) : null);
      }

      function renderRow(person) {
        var isOpen = !!expanded[person.rowKey];
        var detailId = PREFIX + '-person-' + person.rowKey;
        var noSettledDays = isFeishu && person.days.every(function (day) { return day.coverage !== 'reported'; });
        var rate = person.rate;
        var barClass = PREFIX + '-bar-fill';
        if (rate != null && rate >= 0.9) barClass += ' is-good';
        else if (rate != null && rate < 0.5) barClass += ' is-low';
        else if (rate != null && rate < 0.7) barClass += ' is-mid';
        var rateWidth = rate == null ? 0 : Math.max(2, Math.min(100, Math.round(rate * 100)));

        var rowTone = person.abnormalDays > 0
          ? (person.rate != null && person.rate < 0.5 ? ' is-bad' : ' is-issue')
          : '';
        var cells = [
          React.createElement('td', null,
            React.createElement('div', { className: PREFIX + '-namecell' },
              React.createElement('button', {
                type: 'button',
                className: PREFIX + '-caret' + (isOpen ? ' is-open' : ''),
                'aria-expanded': isOpen ? 'true' : 'false',
                'aria-controls': isOpen ? detailId : undefined,
                'aria-label': t('col.detail') + '：' + person.name,
                title: isOpen ? '收起每日明细' : '展开每日明细',
                onClick: function () { toggleRow(person.rowKey); },
              }, React.createElement(ChevronIcon),
                React.createElement('span', { className: PREFIX + '-person' }, person.name)))),
          React.createElement('td', null,
            React.createElement('span', { className: PREFIX + '-dept' }, person.department || '—')),
          React.createElement('td', { className: PREFIX + '-num' }, noSettledDays ? '—' : presentText(person)),
          badgeCell(noSettledDays ? '—' : person.absenceDays, true),
          React.createElement('td', { className: PREFIX + '-num' },
            React.createElement('span', { className: PREFIX + '-hours' },
              React.createElement('b', null, person.actualHours == null ? '—' : hoursText(person.actualHours)),
              ' / ',
              (person.estimatedExpected ? '≈' : '') + hoursText(person.expectedHours),
              person.estimatedHours ? React.createElement('span', {
                className: PREFIX + '-est', title: t('detail.estimated'),
              }, '≈') : null)),
          React.createElement('td', { className: PREFIX + '-num' },
            React.createElement('div', { className: PREFIX + '-rate', title: t('rate.hint') },
              React.createElement('span', { className: PREFIX + '-bar' },
                React.createElement('span', { className: barClass, style: { width: rateWidth + '%' } })),
              React.createElement('span', { className: PREFIX + '-rate-text' }, rateText(rate)))),
        ];
        if (moreColumns) {
          cells.push(badgeCell(noSettledDays ? '—' : person.missing, true));
          cells.push(badgeCell(noSettledDays ? '—' : person.notClocked, true));
          cells.push(badgeCell(noSettledDays ? '—' : person.leaveDays, false));
          cells.push(badgeCell(noSettledDays ? '—' : person.outing, false));
        }
        cells.push(badgeCell(noSettledDays ? '—' : person.abnormalDays, true));
        var row = React.createElement.apply(null,
          ['tr', { key: person.rowKey, className: PREFIX + '-row' + rowTone }].concat(cells));

        if (!isOpen) return React.createElement(React.Fragment, { key: person.rowKey + '-wrap' }, row);

        var detail = React.createElement('tr', { id: detailId, key: person.rowKey + '-detail' },
          React.createElement('td', { colSpan: moreColumns ? 11 : 7, className: PREFIX + '-detailcell' },
            React.createElement('div', { className: PREFIX + '-detailbox' },
              React.createElement('div', { className: PREFIX + '-detailhead' },
                React.createElement('span', null, t('detail.title')),
                person.estimatedHours ? React.createElement('span', null, t('detail.estimated')) : null),
              analysis.hasDaily ? React.createElement('div', { className: PREFIX + '-days' },
                person.days.map(function (day) {
                  var issue = day.coverage === 'reported' && (day.kind === 'missing' || day.kind === 'notClocked' || day.kind === 'absent' || day.kind === 'late' || day.kind === 'early' || day.kind === 'short' || day.crossDay);
                  var leave = day.kind === 'leave';
                  var times = day.punches.length
                    ? day.punches.map(function (punch) { return punch.time; }).join(' → ')
                    : '';
                  if (day.hours > 0) times += (times ? ' · ' : '') + hoursText(day.hours) + 'h';
                  return React.createElement('div', {
                    key: day.date,
                    className: PREFIX + '-day' + (issue ? ' is-issue' : leave ? ' is-leave' : ''),
                  },
                  React.createElement('div', { className: PREFIX + '-day-head' },
                    React.createElement('span', { className: PREFIX + '-day-date' }, day.monthDay),
                    React.createElement('span', { className: PREFIX + '-day-week' }, t('weekday.' + day.weekdayIndex))),
                  React.createElement('div', { className: PREFIX + '-day-times' }, times || '\u00a0'),
                  day.coverage === 'unreported' ? React.createElement('div', { className: PREFIX + '-day-tags' },
                    React.createElement('span', { className: PREFIX + '-tag' }, '飞书未返回记录')) :
                  day.tokens.length || day.kind === 'short' || day.crossDay ? React.createElement('div', { className: PREFIX + '-day-tags' },
                    day.tokens.map(function (token, index) { return renderTag(token, index); }),
                    day.kind === 'short' ? React.createElement('span', { className: PREFIX + '-tag is-short' }, t('status.short')) : null,
                    day.crossDay ? React.createElement('span', { className: PREFIX + '-tag is-crossDay' }, t('status.crossDay')) : null) : null);
                })) : React.createElement('div', { className: PREFIX + '-day-times' }, t('table.noDaily')))));

        return React.createElement(React.Fragment, { key: person.rowKey + '-wrap' }, row, detail);
      }

      var dates = analysis ? analysis.dates : [];
      var rangeText = dates.length ? dates[0].monthDay + ' ~ ' + dates[dates.length - 1].monthDay : '—';

      var busyAny = busy || syncing;
      var headerButtons = React.createElement('div', { className: PREFIX + '-actions' },
        React.createElement('button', {
          type: 'button',
          className: PREFIX + '-btn ' + PREFIX + '-btn-primary',
          onClick: function () { syncFromFeishu(true); },
          disabled: busyAny,
        }, React.createElement(CloudSyncIcon, { size: 15 }), syncing ? t('sync.running') : t('action.sync')),
        permissions.importExport ? React.createElement('button', {
          type: 'button',
          className: PREFIX + '-btn',
          onClick: chooseFile,
          disabled: busyAny,
        }, React.createElement(UploadIcon, { size: 15 }), busy ? t('upload.processing') : (report ? t('action.change') : t('action.import'))) : null,
        analysis && permissions.publish ? React.createElement('button', {
          type: 'button',
          className: PREFIX + '-btn',
          onClick: publishToFeishu,
          disabled: busyAny || publishing || !canPublish,
          title: canPublish ? '发布已结算日期的汇总' : '请先同步可读取的已结算考勤',
        }, React.createElement(ShareIcon, { size: 15 }), publishing ? t('publish.running') : t('action.publish')) : null,
        analysis && permissions.importExport ? React.createElement('button', {
          type: 'button',
          className: PREFIX + '-btn',
          onClick: function () { downloadCsv(buildCsv(analysis, t), t('export.fileName')); },
        }, React.createElement(DownloadIcon), t('action.export')) : null);

      var head = React.createElement('div', { className: PREFIX + '-head' },
        React.createElement('div', { className: PREFIX + '-head-main' },
          React.createElement('div', { className: PREFIX + '-brand' }, React.createElement(CalendarCheckIcon, { size: 20 })),
          React.createElement('div', null,
            React.createElement('span', { className: PREFIX + '-eyebrow' }, t('panel.eyebrow')),
            React.createElement('h1', { className: PREFIX + '-title' }, t('panel.title')),
            React.createElement('p', { className: PREFIX + '-subtitle' }, t('panel.subtitle')))),
        headerButtons);

      var rangeControls = React.createElement('div', { className: PREFIX + '-toolbar ' + PREFIX + '-card' },
        React.createElement('div', { className: PREFIX + '-toolbar-group' },
          React.createElement('span', { className: PREFIX + '-label' }, '飞书同步区间'),
          React.createElement('input', {
            type: 'date', className: PREFIX + '-input', value: syncFrom, max: syncTo || rangeState.today,
            'aria-label': '考勤开始日期', onChange: function (event) { rangeState.change('from', event.target.value); },
          }),
          React.createElement('span', { className: PREFIX + '-label' }, '~'),
          React.createElement('input', {
            type: 'date', className: PREFIX + '-input', value: syncTo, min: syncFrom || undefined, max: rangeState.today,
            'aria-label': '考勤结束日期', onChange: function (event) { rangeState.change('to', event.target.value); },
          }),
          [['thisMonth', '本月'], ['lastMonth', '上月']].map(function (item) {
            return React.createElement('button', { key: item[0], type: 'button', className: PREFIX + '-linkbtn',
              'aria-pressed': rangeState.preset === item[0], onClick: function () { rangeState.setPreset(item[0]); },
            }, item[1]);
          }),
          React.createElement('span', { className: PREFIX + '-hint', role: 'status' },
            !validRange ? '请选择有效日期，结束日期最晚为今天。' : syncing ? t('sync.live') :
              isFeishu && report.rangeKey !== syncKey ? '下方仍显示上次同步区间' :
              rangeState.preset === 'thisMonth' ? '本月自动跟进北京时间今天' : '固定区间')));

      var metaItems = [];
      if (report) {
        var isSyncSource = report.source === 'feishu';
        metaItems.push(React.createElement('span', { key: 'src', className: PREFIX + '-meta-item' },
          t('meta.source') + '：', React.createElement('b', null, isSyncSource ? t('sync.source') : report.name)));
        if (isSyncSource && report.pulledAt) {
          metaItems.push(React.createElement('span', { key: 'pulled', className: PREFIX + '-meta-item' },
            '同步时间：' + new Date(report.pulledAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })));
        }
        if (isSyncSource && Array.isArray(coverage.coveredDays)) {
          metaItems.push(React.createElement('span', { key: 'coverage', className: PREFIX + '-meta-item' },
            coverage.lastReturnedDay ? '飞书最近返回记录日 ' + coverage.lastReturnedDay : '此区间飞书未返回考勤记录'));
          if (coverage.unavailablePeople) metaItems.push(React.createElement('span', { key: 'unavailable', className: PREFIX + '-meta-item' },
            coverage.unavailablePeople + ' 人资料不可读，未计作缺勤'));
          if (coverage.hasIndirectScope) metaItems.push(React.createElement('span', { key: 'scope', className: PREFIX + '-meta-item' },
            '考勤范围：飞书应用直接授权的成员'));
        }
        if (!isSyncSource && report.sheetName) {
          metaItems.push(React.createElement('span', { key: 'sheet-sep', className: PREFIX + '-meta-sep' }));
          metaItems.push(React.createElement('span', { key: 'sheet', className: PREFIX + '-meta-item' },
            t('meta.sheet') + '：', React.createElement('b', null, report.sheetName)));
        }
        metaItems.push(React.createElement('span', { key: 'range-sep', className: PREFIX + '-meta-sep' }));
        metaItems.push(React.createElement('span', { key: 'range', className: PREFIX + '-meta-item' },
          t('meta.range') + '：', React.createElement('b', null, rangeText)));
        metaItems.push(React.createElement('span', { key: 'people-sep', className: PREFIX + '-meta-sep' }));
        metaItems.push(React.createElement('span', { key: 'people', className: PREFIX + '-meta-item' },
          t('stat.people') + '：', React.createElement('b', null, String(analysis ? analysis.stats.people : '—'))));
        if (analysis && (analysis.stats.remedies || analysis.stats.outing || analysis.stats.leaveDays)) {
          metaItems.push(React.createElement('span', { key: 'applied-sep', className: PREFIX + '-meta-sep' }));
          metaItems.push(React.createElement('span', { key: 'applied', className: PREFIX + '-meta-item' },
            t('meta.remedies') + ' ' + analysis.stats.remedies + ' · ' +
            t('meta.outings') + ' ' + analysis.stats.outing + ' · ' +
            t('meta.leaves') + ' ' + formatDays(analysis.stats.leaveDays)));
        }
        if (report.size) {
          metaItems.push(React.createElement('span', { key: 'size-sep', className: PREFIX + '-meta-sep' }));
          metaItems.push(React.createElement('span', { key: 'size', className: PREFIX + '-meta-item' }, formatSize(report.size)));
        }
      }
      var meta = report ? React.createElement('div', { className: PREFIX + '-meta' }, metaItems) : null;

      var body;
      if (!report) {
        body = React.createElement('div', {
          className: PREFIX + '-drop' + (dragging ? ' is-over' : ''),
          onDragOver: function (event) { event.preventDefault(); setDragging(true); },
          onDragEnter: function (event) { event.preventDefault(); setDragging(true); },
          onDragLeave: function (event) { event.preventDefault(); setDragging(false); },
          onDrop: onDrop,
        },
        React.createElement('div', { className: PREFIX + '-drop-icon' }, React.createElement(UploadIcon, { size: 26 })),
        React.createElement('div', { className: PREFIX + '-drop-title' }, dragging ? t('upload.dragging') : t('empty.title')),
        React.createElement('div', { className: PREFIX + '-drop-desc' }, permissions.importExport ? t('empty.desc') : '从飞书同步后查看团队考勤明细。'),
        React.createElement('div', { className: PREFIX + '-drop-actions' },
          React.createElement('button', {
            type: 'button',
            className: PREFIX + '-btn ' + PREFIX + '-btn-primary',
            onClick: function () { syncFromFeishu(true); },
            disabled: busyAny,
          }, React.createElement(CloudSyncIcon, { size: 15 }), syncing ? t('sync.running') : t('action.sync')),
          permissions.importExport ? React.createElement('button', {
            type: 'button',
            className: PREFIX + '-btn',
            onClick: chooseFile,
            disabled: busyAny,
          }, busy ? t('upload.processing') : t('empty.pick')) : null),
        React.createElement('div', { className: PREFIX + '-drop-desc' }, t('sync.hint')),
        React.createElement('div', { className: PREFIX + '-formats' },
          React.createElement('span', { className: PREFIX + '-chip' }, 'xlsx'),
          React.createElement('span', { className: PREFIX + '-chip' }, 'csv')),
        React.createElement('div', { className: PREFIX + '-note' }, t('note.local')));
      } else if (layoutError) {
        body = React.createElement('div', { className: PREFIX + '-error' },
          React.createElement(AlertIcon),
          React.createElement('div', null,
            React.createElement('div', { className: PREFIX + '-error-title' }, t('error.title')),
            React.createElement('div', { className: PREFIX + '-error-detail' }, errorText(layoutError))));
      } else {
        body = React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '18px' } },
          share ? React.createElement('div', {
            className: PREFIX + '-banner ' + (share.ok ? 'is-ok' : 'is-bad'), role: 'status',
          },
          React.createElement('span', null, share.ok
            ? t('publish.ok').replace('{n}', String(share.count))
            : t('publish.failed') + (share.message || '')),
          share.ok && share.url ? React.createElement('a', {
            className: PREFIX + '-banner-link',
            href: share.url,
            target: '_blank',
            rel: 'noopener noreferrer',
          }, t('publish.open')) : null) : null,
          React.createElement('div', { className: PREFIX + '-overview' },
            React.createElement('div', { className: PREFIX + '-hero' },
              React.createElement('svg', {
                className: PREFIX + '-donut',
                width: 78,
                height: 78,
                viewBox: '0 0 78 78',
                'aria-hidden': true,
              },
              React.createElement('circle', {
                cx: 39, cy: 39, r: 31, fill: 'none', strokeWidth: 8,
                style: { stroke: 'color-mix(in srgb, var(--dsw-alias-label-secondary) 16%, transparent)' },
              }),
              React.createElement('circle', {
                cx: 39, cy: 39, r: 31, fill: 'none', strokeWidth: 8, strokeLinecap: 'round',
                transform: 'rotate(-90 39 39)',
                strokeDasharray: ((analysis.stats.avgRate == null ? 0 : Math.max(0, Math.min(1, analysis.stats.avgRate))) * 194.78) + ' 194.78',
                style: {
                  stroke: rateColor(analysis.stats.avgRate),
                  transition: 'stroke-dasharray .45s ease',
                },
              })),
              React.createElement('div', { className: PREFIX + '-hero-main' },
                React.createElement('span', { className: PREFIX + '-hero-label' }, t('stat.rate')),
                React.createElement('span', { className: PREFIX + '-hero-value' }, rateText(analysis.stats.avgRate)),
                React.createElement('span', { className: PREFIX + '-hero-sub' },
                  t('overview.present') + ' ' + formatDays(analysis.stats.attendanceCredit) +
                  ' / ' + formatDays(analysis.stats.accountableDays) + ' ' + t('stat.unit.day')))),
            React.createElement('div', { className: PREFIX + '-mini-grid' },
              miniCard(t('stat.people'), String(analysis.stats.people), '', 'people'),
              miniCard(t('stat.workdays'), String(analysis.stats.workdays), '', 'workdays'),
              miniCard(t('stat.missing'), String(analysis.stats.missing), analysis.stats.missing > 0 ? 'warn' : '', 'missing'),
              miniCard(t('stat.absence'), formatDays(analysis.stats.absenceDays), analysis.stats.absenceDays > 0 ? 'warn' : '', 'absence'),
              miniCard(t('stat.abnormal'), String(analysis.stats.abnormalPeople), analysis.stats.abnormalPeople > 0 ? 'bad' : 'good', 'abnormal'))),
          (function () {
            var trendDays = (analysis.daily || []).slice(-14);
            if (trendDays.length <= 1) return null;
            return React.createElement('div', { className: PREFIX + '-card ' + PREFIX + '-trend' },
              React.createElement('div', { className: PREFIX + '-trend-head' },
                React.createElement('span', { className: PREFIX + '-trend-title' }, t('trend.title')),
                React.createElement('span', { className: PREFIX + '-trend-sub' }, t('trend.sub'))),
              React.createElement('div', { className: PREFIX + '-trend-bars' },
                trendDays.map(function (day) {
                  var percent = day.rate == null ? null : Math.round(day.rate * 100);
                  var note = day.liveToday ? (day.clocked ? '已打卡 ' + day.clocked + ' 人' : '') :
                    !day.coverage ? '飞书未返回' : percent == null ? '无核算记录' : percent + '%';
                  var tone = percent >= 90 ? ' is-good' : percent >= 60 ? '' : percent >= 40 ? ' is-mid' : ' is-low';
                  return React.createElement('div', {
                    key: day.date,
                    className: PREFIX + '-trend-col',
                    title: day.monthDay + ' · ' + note,
                  },
                  React.createElement('div', { className: PREFIX + '-trend-tip' },
                    React.createElement('span', { className: PREFIX + '-trend-tip-day' },
                      day.monthDay + ' ' + t('weekday.' + day.weekdayIndex)),
                    React.createElement('b', { className: PREFIX + '-trend-tip-value' },
                      day.expected ? formatDays(day.present) + ' / ' + formatDays(day.expected) : '—'),
                    React.createElement('span', { className: PREFIX + '-trend-tip-rate' }, note)),
                  React.createElement('div', { className: PREFIX + '-trend-track' },
                    percent == null ? null : React.createElement('div', {
                      className: PREFIX + '-trend-bar' + tone,
                      style: { height: Math.max(4, Math.min(100, percent)) + '%' },
                    })),
                  React.createElement('span', { className: PREFIX + '-trend-label' }, day.monthDay.slice(3)),
                  React.createElement('small', { className: PREFIX + '-trend-label' }, note || '\u00a0'));
                })));
          })(),
          React.createElement('div', { className: PREFIX + '-toolbar ' + PREFIX + '-card' },
            React.createElement('div', { className: PREFIX + '-panel-head' },
              React.createElement('span', { className: PREFIX + '-panel-title' }, t('section.people')),
              React.createElement('span', { className: PREFIX + '-spacer' }),
              React.createElement('div', { className: PREFIX + '-toolbar-group' },
                React.createElement('input', {
                  type: 'search', className: PREFIX + '-input', value: query,
                  placeholder: t('search.placeholder'), 'aria-label': t('search.placeholder'),
                  onChange: function (event) { setQuery(event.target.value); },
                }),
                React.createElement('span', { className: PREFIX + '-divider' }),
                React.createElement('label', { className: PREFIX + '-switchwrap' },
                  React.createElement('button', {
                    type: 'button', role: 'switch',
                    'aria-checked': onlyAbnormal ? 'true' : 'false',
                    className: PREFIX + '-switch',
                    'aria-label': t('filter.abnormal'),
                    onClick: function () { setOnlyAbnormal(!onlyAbnormal); },
                  }),
                  React.createElement('span', { className: PREFIX + '-label' }, t('filter.abnormal'))),
                React.createElement('button', {
                  type: 'button',
                  className: PREFIX + '-linkbtn ' + PREFIX + '-rules-toggle',
                  'aria-expanded': rulesOpen ? 'true' : 'false',
                  onClick: function () { setRulesOpen(!rulesOpen); },
                }, t('rules.title') + (rulesOpen ? ' ▴' : ' ▾')),
                React.createElement('button', {
                  type: 'button',
                  className: PREFIX + '-linkbtn',
                  'aria-expanded': moreColumns ? 'true' : 'false',
                  onClick: function () { setMoreColumns(!moreColumns); },
                }, moreColumns ? t('columns.less') : t('columns.more')))),
            rulesOpen ? React.createElement('div', { className: PREFIX + '-rules-box' },
              React.createElement('div', { className: PREFIX + '-toolbar-group' },
                React.createElement('label', { className: PREFIX + '-label', htmlFor: 'dsh-ab-start' }, t('rules.start')),
                React.createElement('input', {
                  id: 'dsh-ab-start', type: 'time', className: PREFIX + '-input', value: rules.startTime,
                  onChange: function (event) { setRules(Object.assign({}, rules, { startTime: event.target.value || '09:00' })); },
                }),
                React.createElement('label', { className: PREFIX + '-label', htmlFor: 'dsh-ab-end' }, t('rules.end')),
                React.createElement('input', {
                  id: 'dsh-ab-end', type: 'time', className: PREFIX + '-input', value: rules.endTime,
                  onChange: function (event) { setRules(Object.assign({}, rules, { endTime: event.target.value || '18:00' })); },
                }),
                React.createElement('label', { className: PREFIX + '-label', htmlFor: 'dsh-ab-sunday' }, t('rules.sunday')),
                React.createElement('input', {
                  id: 'dsh-ab-sunday', type: 'time', className: PREFIX + '-input', value: rules.sundayStart,
                  title: t('rules.sundayHint'),
                  onChange: function (event) { setRules(Object.assign({}, rules, { sundayStart: event.target.value || '14:00' })); },
                })),
              React.createElement('span', { className: PREFIX + '-divider' }),
              React.createElement('div', { className: PREFIX + '-toolbar-group' },
                React.createElement('label', { className: PREFIX + '-label', htmlFor: 'dsh-ab-crossday' }, t('rules.crossDay')),
                React.createElement('input', {
                  id: 'dsh-ab-crossday', type: 'time', className: PREFIX + '-input', value: rules.crossDayEnd,
                  title: t('rules.crossDayHint'),
                  onChange: function (event) { setRules(Object.assign({}, rules, { crossDayEnd: event.target.value || '01:00' })); },
                }),
                React.createElement('label', { className: PREFIX + '-label', htmlFor: 'dsh-ab-min' }, t('rules.minHours')),
                React.createElement('input', {
                  id: 'dsh-ab-min', type: 'number', min: 0, max: 24, step: 0.5,
                  className: PREFIX + '-input ' + PREFIX + '-input-num', value: rules.minDailyHours,
                  title: t('rules.minHoursHint'),
                  onChange: function (event) {
                    var next = parseFloat(event.target.value);
                    if (!isFinite(next)) next = DEFAULT_RULES.minDailyHours;
                    next = Math.max(0, Math.min(24, next));
                    setRules(Object.assign({}, rules, { minDailyHours: next }));
                  },
                }),
                React.createElement('span', { className: PREFIX + '-label' }, t('unit.hours')),
                React.createElement('span', { className: PREFIX + '-divider' }),
                React.createElement('label', { className: PREFIX + '-switchwrap', title: t('rules.deriveHint') },
                  React.createElement('button', {
                    type: 'button', role: 'switch',
                    'aria-checked': rules.deriveLate ? 'true' : 'false',
                    className: PREFIX + '-switch',
                    'aria-label': t('rules.derive'),
                    onClick: function () { setRules(Object.assign({}, rules, { deriveLate: !rules.deriveLate })); },
                  }),
                  React.createElement('span', { className: PREFIX + '-label' }, t('rules.derive'))))) : null),
          React.createElement('div', { className: PREFIX + '-card ' + PREFIX + '-tablecard' },
            React.createElement('div', { className: PREFIX + '-tablewrap' },
            React.createElement('table', { className: PREFIX + '-table' + (moreColumns ? ' is-wide' : '') },
              React.createElement('thead', null, React.createElement('tr', null,
                React.createElement.apply(null, [React.Fragment, null,
                  headCell(t('col.name'), 'name', false),
                  headCell(t('col.department'), 'department', false),
                  headCell(t('col.present'), 'present', true),
                  headCell(t('col.absence'), 'absence', true),
                  headCell(t('col.hours'), 'hours', true),
                  headCell(t('col.rate'), 'rate', true),
                ].concat(moreColumns ? [
                  headCell(t('col.missing'), 'missing', true),
                  headCell(t('col.notClocked'), 'notClocked', true),
                  headCell(t('col.leave'), 'leave', true),
                  headCell(t('col.outing'), 'outing', true),
                ] : []).concat([
                  headCell(t('col.abnormal'), 'abnormal', true),
                ])))),
              React.createElement('tbody', null,
                filtered.length ? filtered.map(renderRow) : React.createElement('tr', { className: PREFIX + '-emptyrow' },
                  React.createElement('td', { colSpan: moreColumns ? 11 : 7 },
                    React.createElement('div', null, t('table.empty')),
                    React.createElement('small', null, t('table.emptyHint')))))))),
          React.createElement('div', { className: PREFIX + '-note' }, isFeishu ?
            '出勤率按可核算的工作日加权，扣除审批请假；周末只计工时。今日和飞书未返回的日期单独显示。' : t('note.rate')),
          React.createElement('div', { className: PREFIX + '-note' }, t('note.local')));
      }

      return React.createElement('div', { className: PREFIX + '-root' },
        React.createElement('style', { dangerouslySetInnerHTML: { __html: CSS } }),
        React.createElement('div', { className: PREFIX + '-page' },
          head,
          rangeControls,
          meta,
          error ? React.createElement('div', { className: PREFIX + '-error' },
            React.createElement(AlertIcon),
            React.createElement('div', null,
              React.createElement('div', { className: PREFIX + '-error-title' }, errorOrigin === 'sync' ? '未能从飞书同步考勤' : t('error.title')),
              React.createElement('div', { className: PREFIX + '-error-detail' }, error))) : null,
          body,
          React.createElement('input', {
            ref: inputRef,
            type: 'file',
            accept: '.xlsx,.xlsm,.csv,.txt',
            style: { display: 'none' },
            onChange: function (event) {
              var file = event.target.files && event.target.files[0];
              ingest(file);
              event.target.value = '';
            },
          })));
    }

    function createBoundary() {
      class Boundary extends React.Component {
        constructor(props) {
          super(props);
          this.state = { message: '' };
        }

        static getDerivedStateFromError(error) {
          return { message: (error && error.message) || String(error) };
        }

        render() {
          if (this.state.message) {
            return React.createElement('div', { className: PREFIX + '-root' },
              React.createElement('div', { className: PREFIX + '-page' },
                React.createElement('div', { className: PREFIX + '-error' },
                  React.createElement(AlertIcon),
                  React.createElement('div', null,
                    React.createElement('div', { className: PREFIX + '-error-title' }, t('error.title')),
                    React.createElement('div', { className: PREFIX + '-error-detail' }, t('error.parse') + this.state.message)))));
          }
          return this.props.children;
        }
      }
      return Boundary;
    }

    var Boundary = createBoundary();

    function GuardedPage(props) {
      return React.createElement(Boundary, null, React.createElement(AttendancePage, props));
    }

    return GuardedPage;
  }

  /* ------------------------------------------------------ module factory */

  return {
    createPage: function () {
      React = window.React;
      return createPage(function (key) { return ZH[key] || key; }, { subscribe: function () { return function () {}; } });
    },
    parseXlsx: parseXlsx,
    parseDelimited: parseDelimited,
    buildModel: buildModel,
    parseStatusTokens: parseStatusTokens,
    parsePunches: parsePunches,
    classifyDay: classifyDay,
    decodeText: decodeText,
    toMinutes: toMinutes,
  };
})();
