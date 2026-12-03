// Focus that something takes by itself, rather than because the person did
// something, must not take it from a dialog.
//
// The case that made this a rule: at launch the vault asks for its password,
// the field focuses, and then the terminal tab restored from last time becomes
// visible and takes focus (TerminalView focuses its active pane when it is on
// screen). The password went into the terminal behind the dialog, or nowhere.
//
// So a background focus-taker asks dialogHoldsFocus() first, and listens for
// FOCUS_RELEASED to take focus once the dialog has closed, when nothing else
// did. The Modal sends it (components/common/Modal.tsx).

export const FOCUS_RELEASED = 'pmf-ops:focus-released'

/**
 * Is a modal dialog open, or is the keyboard in a panel that floats over the
 * app (the AI command bar, the bug report)? Then that has the keyboard, not
 * the pane behind it. The second case: opening the AI command bar from a tab
 * showing its files switches the tab to its terminal, which then became
 * visible and took the keyboard from the question field.
 */
export function dialogHoldsFocus(): boolean {
  if (document.querySelector('[role="dialog"][aria-modal], [role="alertdialog"][aria-modal]') !== null) return true
  const at = document.activeElement
  return !!at && at !== document.body && at.closest('[role="dialog"], [data-bug-report]') !== null
}

/** Sent once a dialog has gone and left focus on nothing in particular. */
export function releaseFocus(): void {
  setTimeout(() => {
    const now = document.activeElement
    if ((now === null || now === document.body) && !dialogHoldsFocus()) window.dispatchEvent(new Event(FOCUS_RELEASED))
  }, 0)
}
