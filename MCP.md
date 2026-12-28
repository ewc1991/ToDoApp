# Planner MCP server

`POST /api/mcp` lets Claude read and change the planner. Changes go straight into
Firestore, so an open app updates live.

## Tools

| Tool | What it does |
|---|---|
| `get_schedule` | blocks, all-day items and tasks for 1–31 days |
| `list_tasks` | list or search tasks |
| `add_task`, `update_task`, `set_task_completed` | create, edit, tick off tasks |
| `add_block`, `update_block`, `set_block_completed` | the same for the calendar |
| `add_note`, `search_notes`, `get_note` | save, find and read notes |
| `update_note` | add to a note, or replace its text |
| `delete_task`, `delete_block`, `delete_note` | permanently delete one item |

Deletes cannot be undone. Each one takes a single id, and deleting a task also
deletes its time blocks, as in the app. To be asked every time, set the delete
tools to need approval in the connector's settings.

Times are in `America/New_York` (`TIME_ZONE` in `api/_digest.js`).

Recurring tasks are created by the app when a day is opened. Until then
`get_schedule` lists their titles, but Claude cannot tick them off.

## Setup

**1. Make a secret.** Use a new one, not the notes webhook's:

```
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

**2. Add it to Vercel** → Project → Settings → Environment Variables, as
`MCP_SECRET` (Production). `FIREBASE_SERVICE_ACCOUNT` and `NOTES_USER_UID` are
also needed; the notes webhook already uses them (see WEBHOOK.md).

**3. Deploy.** A new environment variable only applies to deployments made after
it was added.

**4. Connect claude.ai.** Connectors → Add → Add custom connector:

- URL: `https://<your-app>.vercel.app/api/mcp`
- Sign-in method: **API key**, the secret as the key, sent as
  **Authorization: Bearer**

If the dialog shows *Request headers* instead, add `authorization` with the value
`Bearer <secret>`, including the word Bearer.

**Claude Code** (optional, separate from the above):

```
claude mcp add --transport http --scope user planner https://<your-app>.vercel.app/api/mcp --header "Authorization: Bearer <secret>"
```

## Security

The secret is the only gate, and it gives access to every task and note. Never put
it in the URL or commit it. If it leaks, change `MCP_SECRET`, redeploy, then remove
and re-add the connector.
