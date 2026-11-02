// The menu for a scheduled block (timed or all-day): toggle done, then delete.
export function blockMenuItems(block, dispatch, deleteLabel) {
  return [
    {
      label: block.completed ? 'Mark as not done' : 'Mark as done',
      onSelect: () => dispatch({ type: 'TOGGLE_BLOCK_COMPLETE', id: block.id }),
    },
    {
      label: deleteLabel,
      danger: true,
      onSelect: () => dispatch({ type: 'DELETE_SCHEDULED_BLOCK', id: block.id }),
    },
  ]
}
