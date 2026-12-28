// Text that exists only on screen, focused or not, or a running dictation.
export const unsaved = () =>
  Boolean(document.querySelector('.modal-backdrop, .recording')) ||
  [...document.querySelectorAll('textarea, input')].some(el =>
    !['checkbox', 'radio', 'button', 'submit'].includes(el.type) && el.value.trim() !== '')
