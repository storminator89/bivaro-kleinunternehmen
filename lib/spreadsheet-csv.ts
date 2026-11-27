/** Keep untrusted text literal when a semicolon-delimited export is opened in a spreadsheet. */
export function spreadsheetTextCell(value: string | null | undefined, alwaysQuote = false): string {
  let text = value ?? '';
  if (/^[\s\u0000-\u001f\u007f\ufeff]*[=+\-@＝＋－＠]/u.test(text) || /^[\t\r\n]/u.test(text)) {
    text = `'${text}`;
  }
  return alwaysQuote || /[;"\r\n]/u.test(text) ? `"${text.replace(/"/gu, '""')}"` : text;
}
