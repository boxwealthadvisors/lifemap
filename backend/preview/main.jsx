import React from 'react'
import { createRoot } from 'react-dom/client'
import Workspace from '../../src/loans/Workspace'
import { createApi } from '../../src/loans/api'
const api = createApi('/api', null, true)
createRoot(document.getElementById('root')).render(
  <>
    <header className="lr-demo">
      <span>
        <i />
        LifeMap
      </span>
      <small>LOCAL PREVIEW · SYNTHETIC DATA</small>
    </header>
    <Workspace api={api} />
  </>,
)
