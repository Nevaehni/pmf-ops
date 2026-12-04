/** Enter or Space on a sidebar row picks it, as a click does. */
export function pickOnKey(pick: () => void): (e: React.KeyboardEvent) => void {
  return (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return
    e.preventDefault()
    pick()
  }
}
