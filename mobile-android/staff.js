import { useEffect, useRef } from 'react'

// Only the Android build calls this hook. Labels follow the actual web table headings;
// a new registered column therefore remains visible in the card layout automatically.
export function useStaffCards() {
  const ref = useRef(null)
  useEffect(() => {
    const shell = ref.current
    if (!shell) return
    const labelTables = () => {
      for (const table of shell.querySelectorAll('table.lm-tbl')) {
        const headings = Array.from(table.querySelectorAll('thead th'), h => h.textContent.trim() || 'Actions')
        table.setAttribute('role', 'table')
        for (const section of table.querySelectorAll('thead,tbody,tfoot')) section.setAttribute('role', 'rowgroup')
        for (const row of table.querySelectorAll('tr')) row.setAttribute('role', 'row')
        for (const head of table.querySelectorAll('th')) head.setAttribute('role', 'columnheader')
        for (const row of table.querySelectorAll('tbody tr')) {
          let column = 0
          for (const cell of row.cells) {
            cell.setAttribute('role', 'cell')
            if (cell.colSpan === 1) cell.dataset.col = headings[column] || ''
            column += cell.colSpan
          }
        }
      }
    }
    const observer = new MutationObserver(labelTables)
    observer.observe(shell, { childList: true, subtree: true, characterData: true })
    labelTables()
    return () => observer.disconnect()
  }, [])
  return ref
}
