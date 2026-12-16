// CSV quoting alone does not stop spreadsheet applications interpreting text as formulas.
export function csvCell(value) {
  if (value == null) return ''
  let cell = String(value)
  if (typeof value === 'string' && /^(?:[\t\r\n]|\s*[=+\-@＝＋－＠])/.test(cell)) cell = "'" + cell
  return /[",\r\n]/.test(cell) ? '"' + cell.replace(/"/g, '""') + '"' : cell
}
