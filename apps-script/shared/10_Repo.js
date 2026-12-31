/**
 * 저장소. 화면·계산 코드는 이 인터페이스만 쓴다.
 *   all(name) → 행 객체 배열 (각 행에 _row: 시트 행 번호)
 *   append(name, [obj])  update(name, _row, patch)  setup()
 *   forget(name) → 읽어 둔 것을 버린다(잠근 뒤에 다시 읽으려고)
 *
 * SheetRepo: 구글 시트. 글자는 앞에 작은따옴표를 붙여 '글자'로 저장한다
 *   → 날짜·시각이 시트에서 멋대로 바뀌지 않고, =로 시작하는 값이 수식으로 실행되지 않는다.
 * MemoryRepo: 로컬 개발·테스트용.
 */
var Repo = (function () {
  function cols(name) { return Schema.table(name).cols; }
  function cellOut(v) {
    if (v === null || v === undefined) return '';
    if (typeof v === 'number' || typeof v === 'boolean') return v;
    var s = String(v);
    return s === '' ? '' : "'" + s;
  }
  function cellIn(v) {
    if (v instanceof Date) return Dates.normalize(v);
    return v;
  }
  /** 날짜 없이 시각만 적힌 칸(시트는 1899-12-30 의 시각으로 돌려준다) */
  function isTimeOnly(v) { return v instanceof Date && v.getFullYear() < 1901; }
  /** 화면에 보이는 시각 글자 → 'HH:MM' ('9:00', '09:00:00', '오전 9:00', '1:30 PM') */
  function timeText(s) {
    s = String(s);
    var m = /(\d{1,2}):(\d{2})/.exec(s);
    if (!m) return s.trim();
    var h = +m[1];
    if (/오후|PM/i.test(s) && h < 12) h += 12;
    if (/오전|AM/i.test(s) && h === 12) h = 0;
    return Dates.pad(h) + ':' + m[2];
  }

  function MemoryRepo(seed) {
    var data = {};
    Schema.TABLES.forEach(function (t) { data[t.name] = []; });
    Object.keys(seed || {}).forEach(function (k) {
      data[k] = (seed[k] || []).map(function (r) { return clean(k, r); });
    });
    function clean(name, r) {
      var o = {};
      cols(name).forEach(function (c) { o[c] = r[c] === undefined || r[c] === null ? '' : r[c]; });
      return o;
    }
    return {
      kind: 'memory',
      all: function (name) {
        if (!data[name]) throw new Error('알 수 없는 시트: ' + name);
        return data[name].map(function (r, i) { var o = clean(name, r); o._row = i + 2; return o; });
      },
      append: function (name, rows) {
        rows.forEach(function (r) { data[name].push(clean(name, r)); });
      },
      update: function (name, row, patch) {
        var r = data[name][row - 2];
        if (!r) throw new Error(name + ' ' + row + '행이 없습니다.');
        Object.keys(patch).forEach(function (k) {
          if (cols(name).indexOf(k) < 0) throw new Error(name + ' 시트에 ' + k + ' 열이 없습니다.');
          r[k] = patch[k];
        });
      },
      updateMany: function (name, items) {
        var self = this;
        (items || []).forEach(function (it) { self.update(name, it.row, it.patch); });
      },
      setup: function () { return []; },
      forget: function () {},
      dump: function () { return JSON.parse(JSON.stringify(data)); }
    };
  }

  /** @param ss SpreadsheetApp.Spreadsheet (테스트에서는 같은 모양의 가짜 객체) */
  function SheetRepo(ss) {
    var cache = {};
    var headers = {};
    function sheet(name) {
      var sh = ss.getSheetByName(name);
      if (!sh) throw new Error('"' + name + '" 시트가 없습니다. 관리 화면의 설정에서 “시트 준비”를 먼저 눌러 주세요.');
      return sh;
    }
    function header(name) {
      if (headers[name]) return headers[name];
      var sh = sheet(name);
      var lc = sh.getLastColumn();
      var h = lc ? sh.getRange(1, 1, 1, lc).getValues()[0].map(function (x) { return String(x).trim(); }) : [];
      cols(name).forEach(function (c) {
        if (h.indexOf(c) < 0) throw new Error('"' + name + '" 시트에 "' + c + '" 열이 없습니다. “시트 준비”를 눌러 주세요.');
      });
      headers[name] = h;
      return h;
    }
    function all(name) {
      if (cache[name]) return cache[name].map(function (r) { return Object.assign({}, r); });
      var sh = sheet(name);
      var h = header(name);
      var lr = sh.getLastRow();
      var out = [];
      if (lr >= 2) {
        var range = sh.getRange(2, 1, lr - 1, h.length);
        var values = range.getValues();
        var shown = null; // 시각만 적힌 칸이 있을 때만 화면 글자를 읽는다
        for (var i = 0; i < values.length; i++) {
          var row = values[i];
          var empty = true;
          var o = {};
          for (var j = 0; j < h.length; j++) {
            if (!h[j]) continue;
            var v;
            if (isTimeOnly(row[j])) {
              shown = shown || range.getDisplayValues();
              v = timeText(shown[i][j]);
            } else v = cellIn(row[j]);
            if (v !== '' && v !== null) empty = false;
            o[h[j]] = v;
          }
          if (empty) continue;
          o._row = i + 2;
          out.push(o);
        }
      }
      cache[name] = out;
      return out.map(function (r) { return Object.assign({}, r); });
    }
    function append(name, rows) {
      if (!rows.length) return;
      var sh = sheet(name);
      var h = header(name);
      var values = rows.map(function (r) { return h.map(function (c) { return c ? cellOut(r[c]) : ''; }); });
      if (Schema.table(name).shared && sh.appendRow) {
        // 두 프로젝트가 같이 쓰는 시트: 마지막 줄 번호를 계산해 쓰면 동시에 쓸 때 한쪽이 덮인다. appendRow 는 시트가 한 줄씩 붙인다.
        values.forEach(function (v) { sh.appendRow(v); });
      } else {
        var last = sh.getLastRow();
        if (sh.getMaxRows && sh.insertRowsAfter) {
          var capacity = sh.getMaxRows();
          var extra = last + values.length - capacity;
          if (extra > 0) sh.insertRowsAfter(capacity, extra);
        }
        sh.getRange(last + 1, 1, values.length, h.length).setValues(values);
      }
      delete cache[name];
    }
    function update(name, row, patch) {
      var sh = sheet(name);
      var h = header(name);
      var changes = Object.keys(patch).map(function (key) {
        var column = h.indexOf(key);
        if (column < 0) throw new Error(name + ' 시트에 ' + key + ' 열이 없습니다.');
        return { column: column, value: cellOut(patch[key]) };
      }).sort(function (a, b) { return a.column - b.column; });
      delete cache[name];
      // 연속된 열만 묶어서 쓴다. 사이에 있는 다른 열의 값과 수식은 건드리지 않는다.
      for (var start = 0; start < changes.length;) {
        var first = changes[start].column;
        var values = [changes[start].value];
        var next = start + 1;
        while (next < changes.length && changes[next].column === first + values.length) {
          values.push(changes[next].value);
          next++;
        }
        sh.getRange(row, first + 1, 1, values.length).setValues([values]);
        start = next;
      }
    }
    /**
     * 여러 줄을 한꺼번에 고친다: [{ row, patch }]. 바뀌는 칸만 쓰되, 이웃한 줄·열은 한 덩어리로 묶어 시트 쓰기 횟수를 줄인다.
     * (한 줄씩 update 하면 100명에 100번 넘게 쓴다.) 바뀌지 않는 칸과 사이의 다른 열은 건드리지 않는다.
     */
    function updateMany(name, items) {
      items = items || [];
      if (!items.length) return;
      var sh = sheet(name);
      var h = header(name);
      var byCol = {}; // 열 → { 줄: 값 }
      items.forEach(function (it) {
        Object.keys(it.patch).forEach(function (key) {
          var column = h.indexOf(key);
          if (column < 0) throw new Error(name + ' 시트에 ' + key + ' 열이 없습니다.');
          (byCol[column] = byCol[column] || {})[it.row] = cellOut(it.patch[key]);
        });
      });
      delete cache[name];
      var open = {};   // '시작줄:줄수' → 바로 왼쪽 열에서 끝난 덩어리
      var blocks = [];
      Object.keys(byCol).map(Number).sort(function (a, b) { return a - b; }).forEach(function (column) {
        var rows = Object.keys(byCol[column]).map(Number).sort(function (a, b) { return a - b; });
        var next = {};
        for (var i = 0; i < rows.length;) {
          var j = i;
          while (j + 1 < rows.length && rows[j + 1] === rows[j] + 1) j++;
          var key = rows[i] + ':' + (j - i + 1);
          var b = open[key];
          if (!b || b.col + b.values[0].length !== column) {
            b = { row: rows[i], col: column, values: [] };
            for (var k = i; k <= j; k++) b.values.push([]);
            blocks.push(b);
          }
          for (var n = i; n <= j; n++) b.values[n - i].push(byCol[column][rows[n]]);
          next[key] = b;
          i = j + 1;
        }
        open = next;
      });
      blocks.forEach(function (b) { sh.getRange(b.row, b.col + 1, b.values.length, b.values[0].length).setValues(b.values); });
    }
    /** 없는 시트·열만 더한다. 지우지 않는다. */
    function setup() {
      var log = [];
      Schema.TABLES.forEach(function (t) {
        var sh = ss.getSheetByName(t.name);
        if (!sh) {
          sh = ss.insertSheet(t.name);
          log.push(t.name + ' 시트를 만들었어요');
        }
        var lc = sh.getLastColumn();
        var h = lc ? sh.getRange(1, 1, 1, lc).getValues()[0].map(function (x) { return String(x).trim(); }) : [];
        var add = t.cols.filter(function (c) { return h.indexOf(c) < 0; });
        var fresh = sh.getLastRow() <= 1; // 아직 자료가 없는 시트
        if (add.length) {
          sh.getRange(1, h.length + 1, 1, add.length).setValues([add]);
          log.push(t.name + ' 시트에 ' + add.join(', ') + ' 열을 더했어요');
        }
        // 칸을 '일반 텍스트'로: 사람이 시트에 직접 적어도 날짜·시각·숫자가 멋대로 바뀌지 않는다.
        // 이미 자료가 든 칸의 서식은 건드리지 않는다(날짜로 저장된 값이 숫자 글자로 바뀔 수 있어서) — 빈 시트와 새로 더한 열에만 건다.
        if (sh.getMaxRows && sh.getMaxColumns) {
          var area = fresh ? sh.getRange(1, 1, sh.getMaxRows(), sh.getMaxColumns())
            : (add.length ? sh.getRange(1, h.length + 1, sh.getMaxRows(), add.length) : null);
          if (area && area.setNumberFormat) area.setNumberFormat('@');
        }
        if (sh.setFrozenRows) sh.setFrozenRows(1);
        if (t.note && sh.getRange(1, 1).setNote) sh.getRange(1, 1).setNote(t.note);
        if (t.append && sh.getProtections) {
          if (!sh.getProtections(protectionType()).length) {
            sh.protect().setDescription('원본 기록 — 고치거나 지우지 마세요').setWarningOnly(true);
            log.push(t.name + ' 시트에 수정 경고를 걸었어요');
          }
        }
        delete headers[t.name];
      });
      return log;
    }
    function protectionType() {
      return typeof SpreadsheetApp !== 'undefined' ? SpreadsheetApp.ProtectionType.SHEET : 'SHEET';
    }
    function forget(name) { if (name) delete cache[name]; else cache = {}; }
    return { kind: 'sheet', all: all, append: append, update: update, updateMany: updateMany, setup: setup, forget: forget };
  }

  return { MemoryRepo: MemoryRepo, SheetRepo: SheetRepo, cellOut: cellOut };
})();
