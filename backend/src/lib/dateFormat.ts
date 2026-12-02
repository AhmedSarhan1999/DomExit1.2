/**
 * Explicit Moscow timezone formatter preventing UTC Cloud Function clocks from displaying UTC as MSK.
 */
export function formatMskDateTime(input: string | number | Date = new Date()): string {
  const d = input instanceof Date ? input : new Date(input);
  const safeDate = Number.isNaN(d.getTime()) ? new Date() : d;
  return `${new Intl.DateTimeFormat('ru-RU', {
    timeZone: 'Europe/Moscow',
    dateStyle: 'short',
    timeStyle: 'medium',
  }).format(safeDate)} МСК`;
}
