# Scheduled jobs

One route needs to run on a timer: `/api/push-due`, every 30 minutes. It sends
the reminder notifications for unfinished scheduled items (see `PUSH.md`).

## Why cron-job.org instead of Vercel Cron

Vercel Cron is the obvious first choice, but the Hobby plan caps every cron job
at once a day, which is useless for a 30-minute check. So the call comes from
[cron-job.org](https://cron-job.org) (free), and there is no `vercel.json` in
this repo.

## Setup

Create a cron-job.org job:

1. **Title** — anything recognizable, e.g. "Planner — push-due".
2. **URL** — `https://<your-app>.vercel.app/api/push-due`.
3. **Schedule** — every 30 minutes.
4. **Request method** — GET.
5. **Advanced → Custom headers** — add `Authorization: Bearer <CRON_SECRET>`,
   the same secret set in Vercel's env vars.
6. Save, then use "Test run" to confirm a 200 response before trusting the
   schedule.

## Checking the job actually ran

cron-job.org's job detail page keeps an execution history with status codes and
response times — check there first if reminders seem to have stopped. The route
also supports `?dryRun=1` for checking the matching logic by hand; see `PUSH.md`.
