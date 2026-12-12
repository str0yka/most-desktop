export function parseUnsigned(value?: string) {
  if (typeof value !== 'string' || !/^\d{1,20}$/.test(value)) return null;
  const number = BigInt(value);
  return number <= 18_446_744_073_709_551_615n ? number : null;
}

export function formatLocalDate(date: Date) {
  const day = String(date.getDate()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const year = String(date.getFullYear()).padStart(4, '0');
  return `${day}.${month}.${year}`;
}

export function formatLastUpdated(value?: string) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/.test(value)) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 19) !== value.slice(0, 19)) return '';
  const hour = String(date.getHours()).padStart(2, '0');
  const minute = String(date.getMinutes()).padStart(2, '0');
  return `Last updated: ${formatLocalDate(date)} ${hour}:${minute}`;
}

export function formatBytes(bytes: bigint) {
  const units = ['B', 'kB', 'MB', 'GB', 'TB', 'PB', 'EB'];
  let unitIndex = 0;
  let unitSize = 1n;
  while (bytes >= unitSize * 1000n) {
    unitSize *= 1000n;
    unitIndex++;
  }
  const tenths = (bytes * 10n + unitSize / 2n) / unitSize;
  const decimal = tenths % 10n;
  return `${tenths / 10n}${decimal ? `.${decimal}` : ''} ${units[unitIndex]}`;
}
