// Project folders form a tree through `parentId` (null at the top level) and
// keep their order among siblings in `sortIndex`.

const bySortIndex = (a, b) =>
  (a.sortIndex ?? 0) - (b.sortIndex ?? 0) ||
  String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? ''));

// Two devices can each move a folder into the other's before they sync, leaving
// a loop no page can reach. The lowest id in a loop counts as top level.
function breaksLoop(p, byId) {
  const loop = [];
  const seen = new Set();
  let cur = p;
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    loop.push(cur.id);
    cur = cur.parentId ? byId.get(cur.parentId) : null;
  }
  return cur === p && loop.every(id => p.id <= id);
}

// The folders directly inside parentId, in display order. A folder whose parent
// no longer exists (deleted on another device mid-sync) shows at the top level
// rather than vanishing.
export function childFolders(projects, parentId = null) {
  const byId = new Map(projects.map(p => [p.id, p]));
  return projects
    .filter(p => {
      const parent = p.parentId && byId.has(p.parentId) && !breaksLoop(p, byId) ? p.parentId : null;
      return parent === (parentId ?? null);
    })
    .sort(bySortIndex);
}

// The chain of folders from the top level down to id, inclusive. Stops on a
// cycle so a bad write can't hang the page.
export function folderPath(projects, id) {
  const byId = new Map(projects.map(p => [p.id, p]));
  const path = [];
  const seen = new Set();
  let cur = byId.get(id);
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    path.unshift(cur);
    cur = cur.parentId ? byId.get(cur.parentId) : null;
  }
  return path;
}

// id and every folder nested anywhere under it.
export function descendantIds(projects, id) {
  const out = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const p of projects) {
      if (p.parentId && out.has(p.parentId) && !out.has(p.id)) {
        out.add(p.id);
        grew = true;
      }
    }
  }
  return out;
}

// Notes that belong on the Notes tab: no folder, or a folder that is gone.
export function inboxNotes(notes, projects) {
  const ids = new Set(projects.map(p => p.id));
  return notes.filter(n => !n.projectId || !ids.has(n.projectId));
}

// Every folder as a flat, indented list for a picker. excludeId drops that
// folder and everything under it, so a folder can't be moved inside itself.
export function folderOptions(projects, excludeId = null) {
  const excluded = excludeId ? descendantIds(projects, excludeId) : new Set();
  const out = [];
  const walk = (parentId, depth) => {
    for (const p of childFolders(projects, parentId)) {
      if (excluded.has(p.id)) continue;
      out.push({ id: p.id, name: p.name, depth });
      walk(p.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

// sortIndex that puts a folder last among parentId's children.
export function nextFolderIndex(projects, parentId = null) {
  return childFolders(projects, parentId)
    .reduce((max, p) => Math.max(max, p.sortIndex ?? -1), -1) + 1;
}
