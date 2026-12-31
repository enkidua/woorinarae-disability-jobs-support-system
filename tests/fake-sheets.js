// 구글 시트 흉내: getRange/getValues/setValues 와, 작은따옴표로 시작하는 값을 글자로 저장하는 동작.
function FakeSheet() {
  const grid = [];
  const sheet = {
    grid,
    getLastRow: () => grid.length,
    getLastColumn: () => grid.reduce((m, r) => Math.max(m, r.length), 0),
    getRange: (r, c, nr = 1, nc = 1) => ({
      getValues: () => {
        const out = [];
        for (let i = 0; i < nr; i++) {
          const row = [];
          for (let j = 0; j < nc; j++) row.push(grid[r - 1 + i] && grid[r - 1 + i][c - 1 + j] !== undefined ? grid[r - 1 + i][c - 1 + j] : '');
          out.push(row);
        }
        return out;
      },
      setValues: (v) => {
        v.forEach((row, i) => row.forEach((x, j) => {
          grid[r - 1 + i] = grid[r - 1 + i] || [];
          if (typeof x === 'string' && x.startsWith('=')) throw new Error('수식이 그대로 들어감: ' + x);
          grid[r - 1 + i][c - 1 + j] = typeof x === 'string' && x.startsWith("'") ? x.slice(1) : x;
        }));
      },
      setNote: () => {}
    }),
    appendRow: (row) => {
      if (row.some((x) => typeof x === 'string' && x.startsWith('='))) throw new Error('수식이 그대로 들어감');
      grid.push(row.map((x) => (typeof x === 'string' && x.startsWith("'") ? x.slice(1) : x)));
    },
    setFrozenRows: () => {}
  };
  return sheet;
}
function FakeSpreadsheet() {
  const sheets = {};
  return { sheets, getSheetByName: (n) => sheets[n] || null, insertSheet: (n) => (sheets[n] = FakeSheet()) };
}
module.exports = { FakeSpreadsheet };
