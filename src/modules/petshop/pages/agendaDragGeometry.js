// A gesture owns its measurements. All slot rectangles share the daily grid's
// coordinate system. Scrolling translates that origin; resizing/reflow changes
// the rectangles and rebuilds the snapshot. No writes or sorts in a hit test.
const SELECTOR = 'button[aria-label^="Agendar as "]:not(:disabled)'
const bounds = (r) => ({ left:r.left, right:r.right, top:r.top, bottom:r.bottom })
const clampBounds = (r, c, x, y) => ({
  left:x ? Math.max(r.left,c.left) : r.left, right:x ? Math.min(r.right,c.right) : r.right,
  top:y ? Math.max(r.top,c.top) : r.top, bottom:y ? Math.min(r.bottom,c.bottom) : r.bottom,
})
const inside = (x,y,r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom
const clips = (v) => /^(auto|scroll|hidden|clip|overlay)$/.test(v)

export function createAgendaDragGeometry(root, onChange) {
  let grid, rows, columns, clippers, clip, gridWidth, gridHeight, dirtyClip = true
  let observer, resize
  function invalidate() { rows = undefined; dirtyClip = true; onChange?.() }
  const geometryNode = n => n?.matches?.('.yuisync-agenda-daily-grid,[data-agenda-staff-column],button[aria-label^="Agendar as "]')
  const inspect = records => {
    if (records.some(r => r.type === 'childList'
      ? [...r.addedNodes,...r.removedNodes].some(n => geometryNode(n) || n.querySelector?.(SELECTOR))
      : geometryNode(r.target) && r.oldValue !== r.target.getAttribute(r.attributeName))) invalidate()
  }
  if (typeof MutationObserver !== 'undefined') {
    observer = new MutationObserver(inspect)
    observer.observe(root,{childList:true,subtree:true,attributes:true,attributeOldValue:true,
      attributeFilter:['hidden','inert','aria-hidden','disabled','style','class','aria-label','data-yuisync-lunch-collapsed']})
  }
  if (typeof ResizeObserver !== 'undefined') resize = new ResizeObserver(invalidate)
  function rebuild() {
    const nextGrid = root.querySelector('.yuisync-agenda-daily-grid')
    if (nextGrid !== grid) {
      resize?.disconnect()
      grid = nextGrid
      if (grid) resize?.observe(grid)
    }
    const origin = grid ? grid.getBoundingClientRect() : {left:0,top:0}
    gridWidth = origin.width
    gridHeight = origin.height
    const entries = []
    const byColumn = new Map()
    for (const slot of (grid || root).querySelectorAll(SELECTOR)) {
      if (slot.hidden || slot.style.display === 'none' || slot.style.visibility === 'hidden'
        || slot.closest('[hidden], [inert], [aria-hidden="true"]')) continue
      // Supported browsers also exclude visibility:hidden/content-visibility:hidden ancestors.
      if (slot.checkVisibility && !slot.checkVisibility({ visibilityProperty: true })) continue
      const r = slot.getBoundingClientRect()
      if (!(r.right > r.left && r.bottom > r.top)) continue
      const left = r.left - origin.left, right = r.right - origin.left
      const row = { slot, left, right, top: r.top - origin.top, bottom: r.bottom - origin.top, order: entries.length }
      entries.push(row)
      const key = left + ':' + right
      let column = byColumn.get(key)
      if (!column) {
        column = { left, right, rows: [] }
        byColumn.set(key, column)
      }
      column.rows.push(row)
    }
    rows = entries
    columns = [...byColumn.values()]
    clippers = []
    for (let node=grid?.parentElement;node && node!==document.documentElement;node=node.parentElement) {
      const style = getComputedStyle(node)
      const x = clips(style.overflowX || style.overflow), y = clips(style.overflowY || style.overflow)
      if (x || y) clippers.push({node,x,y})
    }
    dirtyClip = true
    return origin
  }
  const scrolled = () => { dirtyClip = true; if (!grid) rows=undefined; onChange?.() }
  document.addEventListener('scroll',scrolled,true)
  window.addEventListener('scroll',scrolled)
  window.addEventListener('resize',invalidate)
  window.visualViewport?.addEventListener('resize',invalidate)
  window.visualViewport?.addEventListener('scroll',scrolled)
  return {
    snapshot() {
      if (observer) inspect(observer.takeRecords())
      let origin = !rows ? rebuild() : grid ? grid.getBoundingClientRect() : {left:0,top:0}
      // CSS scale/zoom can change viewport geometry without a ResizeObserver notification.
      if (grid && (origin.width !== gridWidth || origin.height !== gridHeight)) origin = rebuild()
      if (dirtyClip) {
        const vv=window.visualViewport
        clip={left:vv?.offsetLeft||0,top:vv?.offsetTop||0,right:(vv?.offsetLeft||0)+(vv?.width||window.innerWidth),
          bottom:(vv?.offsetTop||0)+(vv?.height||window.innerHeight)}
        for (const {node,x,y} of clippers) clip = clampBounds(clip,node.getBoundingClientRect(),x,y)
        dirtyClip=false
      }
      const activeClip = grid ? clampBounds(clip,origin,true,true) : bounds(clip)
      return {rows, columns, x:origin.left,y:origin.top,clip:activeClip}
    },
    dispose() {
      observer?.disconnect();resize?.disconnect()
      document.removeEventListener('scroll',scrolled,true);window.removeEventListener('scroll',scrolled)
      window.removeEventListener('resize',invalidate);window.visualViewport?.removeEventListener('resize',invalidate)
      window.visualViewport?.removeEventListener('scroll',scrolled)
    },
  }
}

export function chooseAgendaSlot(snapshot, x, y) {
  if (!snapshot || !inside(x,y,snapshot.clip)) return null
  const { columns, clip } = snapshot
  const px = x - snapshot.x, py = y - snapshot.y
  const top = clip.top - snapshot.y, bottom = clip.bottom - snapshot.y
  const left = clip.left - snapshot.x, right = clip.right - snapshot.x
  let exact, nearest, exactDist = Infinity, nearDist = Infinity
  const nearer = (d, best, row, prior) => d < best || (d === best && row.order < prior.order)
  const visit = (onlyAligned) => {
    for (const column of columns) {
      if (column.right <= left || column.left >= right) continue
      if (onlyAligned && (px < column.left - 48 || px > column.right + 48)) continue
      for (const row of column.rows) {
        if (row.bottom <= top || row.top >= bottom) continue
        const dy = Math.abs((row.top + row.bottom) / 2 - py)
        if (inside(px, py, row)) {
          const d = ((row.left + row.right) / 2 - px) ** 2 + dy ** 2
          if (nearer(d, exactDist, row, exact)) { exact = row; exactDist = d }
        }
        if (nearer(dy, nearDist, row, nearest)) { nearest = row; nearDist = dy }
      }
    }
  }
  // Preserve native DOM tie-breaking without reading/sorting every button on
  // every movement. A regular hit examines only the adjacent candidate columns.
  visit(true)
  if (!nearest) visit(false)
  return (exact || nearest)?.slot || null
}

export function agendaScrollStep(y, top, bottom, position, max) {
  const margin=Math.min(92,(bottom-top)/2)
  if (margin<=0 || max<=0 || y<top || y>bottom) return 0
  const distance=y<top+margin ? y-top : y>bottom-margin ? bottom-y : margin
  if (distance>=margin) return 0
  const speed=Math.ceil(15*(1-Math.max(0,distance)/margin)**2)
  if (y < top + margin) return position > 0 ? -Math.min(position,speed) : 0
  return Math.min(Math.max(0,max-position),speed)
}
