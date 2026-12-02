export function decodeCsv(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('shift_jis', { fatal: true }).decode(bytes);
  }
}

export function parseCsvRows(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  let closedQuote = false;
  function finishCell() {
    row.push(cell);
    cell = '';
    closedQuote = false;
  }
  function finishRow() {
    finishCell();
    if (row.some(value => value.trim())) rows.push(row);
    row = [];
  }
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (char === '"') {
        quoted = false;
        closedQuote = true;
      } else {
        cell += char;
      }
    } else if (char === ',') {
      finishCell();
    } else if (char === '\r' || char === '\n') {
      if (char === '\r' && text[i + 1] === '\n') i++;
      finishRow();
    } else if (char === '"' && !cell && !closedQuote) {
      quoted = true;
    } else {
      if (closedQuote || char === '"') throw new Error('CSVの引用符を確認してください');
      cell += char;
    }
  }
  if (quoted) throw new Error('CSVの引用符が閉じていません');
  finishRow();
  return rows;
}
export function parseCsv(text) {
  const rows = parseCsvRows(text);
  const headers = (rows.shift() ?? []).map(label => label.trim());
  if (new Set(headers).size !== headers.length || rows.some(values => values.length !== headers.length)) {
    throw new Error('CSVの列数または見出しが一致しません');
  }
  return { headers, rows: rows.map(values => Object.fromEntries(headers.map((key, i) => [key, values[i]]))) };
}
