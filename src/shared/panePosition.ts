/**
 * Where a pane sits in its tab, in words an agent (or a person) can use:
 * "left", "bottom right", "the whole tab".
 *
 * The MCP terminal tools list every terminal in the window, and a split tab
 * holds two to four of them. Ids alone left an agent unable to tell which one
 * the user meant by "the one on the right", or to say which one it was about
 * to type into. Mirrors how PaneGrid lays panes out: along one axis, or tiled
 * two columns wide with a third pane taking the whole left column.
 */
export type PaneArrangement = 'h' | 'v' | 'tiles'

const ALONG_V = [[], ['whole tab'], ['left', 'right'], ['left', 'middle', 'right'], ['far left', 'left of middle', 'right of middle', 'far right']]
const ALONG_H = [[], ['whole tab'], ['top', 'bottom'], ['top', 'middle', 'bottom'], ['top', 'upper middle', 'lower middle', 'bottom']]
const TILED: Record<number, string[]> = {
  3: ['left', 'top right', 'bottom right'],
  4: ['top left', 'top right', 'bottom left', 'bottom right']
}

/** `index` is 0-based within the tab's pane order. */
export function panePosition(arrangement: PaneArrangement, count: number, index: number): string {
  if (count <= 1) return 'whole tab'
  // Tiles differ from side by side only from three panes up.
  const table = arrangement === 'tiles' && count >= 3 ? TILED[count] : arrangement === 'h' ? ALONG_H[count] : ALONG_V[count]
  return table?.[index] ?? `pane ${index + 1} of ${count}`
}

/** How the tab is split, for the line above its panes. */
export function arrangementName(arrangement: PaneArrangement, count: number): string {
  if (count <= 1) return 'one pane'
  if (arrangement === 'tiles' && count >= 3) return `${count} panes, tiled`
  return `${count} panes, ${arrangement === 'h' ? 'one above the other' : 'side by side'}`
}
