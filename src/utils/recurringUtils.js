// Recurrence types whose incomplete instances roll forward to today.
// daily/weekdays/weekends deliberately don't roll — a missed day is just missed.
// 'custom' does roll: it spans weeks or months, so an instance left undone
// would otherwise be pruned before its next occurrence ever came round.
export const ROLLOVER_TYPES = new Set(['weekly', 'biweekly', 'monthly', 'custom']);

function matchesWeekOccurrence(date, occurrence) {
  if (occurrence === -1) {
    const next = new Date(date); next.setDate(date.getDate() + 7);
    return next.getMonth() !== date.getMonth();
  }
  return Math.ceil(date.getDate() / 7) === occurrence;
}

// Intervals longer than one period count from here. createdAt is a UTC time, so
// its date can be tomorrow's; anchorDate, saved as the local day, wins over it.
export const anchorOf = (template) =>
  template.startDate || template.anchorDate || template.createdAt?.slice(0, 10);

// Day 31 falls on the last day of a shorter month rather than skipping it.
const isDayOfMonth = (template, y, m, d) =>
  d === Math.min(template.dayOfMonth ?? 1, new Date(y, m, 0).getDate());

export const shouldRecurOnDate = (template, dateStr) => {
  if (template.startDate && dateStr < template.startDate) return false;
  if (template.endDate   && dateStr > template.endDate)   return false;

  const [y, m, d] = dateStr.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  const dow  = date.getDay(); // 0=Sun

  switch (template.recurrenceType) {
    case 'daily':    return true;
    case 'weekdays': return dow >= 1 && dow <= 5;
    case 'weekends': return dow === 0 || dow === 6;
    case 'weekly':   return dow === (template.dayOfWeek ?? 0);
    case 'biweekly': {
      if (dow !== (template.dayOfWeek ?? 0)) return false;
      const anchorStr = anchorOf(template);
      if (!anchorStr) return true;
      const [sy, sm, sd] = anchorStr.split('-').map(Number);
      const anchorDate = new Date(sy, sm - 1, sd);
      // Normalize to first matching weekday on or after anchor so mismatched startDates align
      const skip = (7 + (template.dayOfWeek ?? 0) - anchorDate.getDay()) % 7;
      const anchor = new Date(anchorDate); anchor.setDate(anchorDate.getDate() + skip);
      const diffDays  = Math.round((date - anchor) / 86400000);
      const diffWeeks = Math.floor(diffDays / 7);
      return diffWeeks % 2 === 0 && diffDays >= 0;
    }
    case 'monthly': {
      const mode = template.monthlyMode || 'dayOfMonth';
      if (mode === 'dayOfMonth') return isDayOfMonth(template, y, m, d);
      if (dow !== (template.dayOfWeek ?? 0)) return false;
      return matchesWeekOccurrence(date, template.monthlyWeekOccurrence ?? 1);
    }
    case 'custom': {
      const interval = template.customInterval ?? 1;
      const unit     = template.customUnit ?? 'weeks';
      if (unit === 'weeks') {
        if (dow !== (template.dayOfWeek ?? 0)) return false;
        if (interval <= 1) return true;
        const anchorStr = anchorOf(template);
        if (!anchorStr) return true;
        const [sy, sm, sd] = anchorStr.split('-').map(Number);
        const anchorDate = new Date(sy, sm - 1, sd);
        const skip = (7 + (template.dayOfWeek ?? 0) - anchorDate.getDay()) % 7;
        const anchor = new Date(anchorDate); anchor.setDate(anchorDate.getDate() + skip);
        const diffDays  = Math.round((date - anchor) / 86400000);
        if (diffDays < 0) return false;
        return Math.floor(diffDays / 7) % interval === 0;
      } else { // months
        let monthMatches;
        const anchorStr = anchorOf(template);
        if (!anchorStr || interval <= 1) {
          monthMatches = true;
        } else {
          const [sy, sm] = anchorStr.split('-').map(Number);
          const mDiff    = (y - sy) * 12 + (m - sm);
          monthMatches   = mDiff >= 0 && mDiff % interval === 0;
        }
        if (!monthMatches) return false;
        const mode = template.monthlyMode || 'dayOfMonth';
        if (mode === 'dayOfMonth') return isDayOfMonth(template, y, m, d);
        if (dow !== (template.dayOfWeek ?? 0)) return false;
        return matchesWeekOccurrence(date, template.monthlyWeekOccurrence ?? 1);
      }
    }
    default: return false;
  }
};

// The same template and date always give the same id, so two devices creating
// an instance at once write one record instead of two.
export const instanceId = (templateId, dateStr) => `${templateId}_${dateStr}`;

// Templates that owe an instance on dateStr. One that was moved to another day
// still holds its original id, and is not made again.
export const templatesNeedingInstance = (templates, tasks, dateStr) => {
  const already = new Set(
    tasks
      .filter(t => t.assignedDate === dateStr && t.recurringTemplateId)
      .map(t => t.recurringTemplateId)
  );
  const ids = new Set(tasks.map(t => t.id));
  return templates.filter(t =>
    !already.has(t.id) && !ids.has(instanceId(t.id, dateStr)) && shouldRecurOnDate(t, dateStr));
};

// What has to change on instances that already exist when a template is edited.
// Only dates the edit adds to the schedule are filled in, so an instance that
// was deleted on purpose stays deleted.
export const templateEditPlan = ({ before, after, tasks, linkedTaskIds, generatedDates, todayStr }) => {
  const was = (d) => shouldRecurOnDate(before, d);
  const is = (d) => shouldRecurOnDate(after, d);
  const mine = tasks.filter(t => t.recurringTemplateId === after.id && !t.completed && t.assignedDate);
  // Missed days of a daily item would all roll onto today once it starts rolling.
  const startsRolling = !ROLLOVER_TYPES.has(before.recurrenceType) && ROLLOVER_TYPES.has(after.recurrenceType);

  const removeIds = mine
    .filter(t => !linkedTaskIds.has(t.id))
    // One not on the old schedule was moved or rolled there, so it is left be.
    .filter(t => (t.assignedDate >= todayStr ? was(t.assignedDate) && !is(t.assignedDate) : startsRolling))
    .map(t => t.id);
  const removed = new Set(removeIds);

  const textChanged = before.title !== after.title || (before.notes || '') !== (after.notes || '');
  const renameIds = !textChanged ? [] : mine
    .filter(t => t.assignedDate >= todayStr && !removed.has(t.id)
      && t.title === before.title && (t.notes || '') === (before.notes || ''))
    .map(t => t.id);

  const addDates = generatedDates.filter(d =>
    d >= todayStr && !was(d) && templatesNeedingInstance([after], tasks, d).length > 0);
  return { removeIds, renameIds, addDates };
};
