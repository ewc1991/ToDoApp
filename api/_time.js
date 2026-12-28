// The planner's own time zone. Vercel's functions run in UTC, where the date
// rolls over during the evening in New York.
export const TIME_ZONE = 'America/New_York';

export function dateInZone(now = new Date(), timeZone = TIME_ZONE) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
}
