import { useEffect, useState, useCallback, useRef } from 'react'
import { Folder, FolderPlus, Upload, Camera, Search, FileImage, X } from 'lucide-react'
import { date } from './insights'
const categories = [
  'Sanction',
  'Agreement',
  'Disbursement',
  'Statement',
  'Repayment schedule',
  'Rate revision',
  'Collateral',
  'Insurance',
  'Tax certificate',
  'Receipt',
  'Correspondence',
  'Prepayment',
  'Closure & NOC',
  'Other',
]
const fy = (value) => {
  const d = value?.slice(0, 10)
  if (!d) return 'Undated'
  const y = Number(d.slice(0, 4)) - (Number(d.slice(5, 7)) < 4 ? 1 : 0)
  return y + '–' + String(y + 1).slice(-2)
}
export default function Documents({ id, api, refresh }) {
  const root = '/loans/' + id + '/documents'
  const [entries, list] = useState(null),
    [parent, go] = useState(null),
    [bin, trash] = useState(false)
  const [error, fail] = useState(''),
    [busy, progress] = useState(''),
    [image, show] = useState(null)
  const [term, filter] = useState(''),
    [year, pick] = useState(''),
    [sort, order] = useState('newest')
  const [category, classify] = useState('Statement'),
    [day, dateFile] = useState(''),
    [edit, setEdit] = useState(null)
  const picker = useRef(null),
    camera = useRef(null)
  const load = useCallback(async () => {
    const { entries } = await api(root)
    list(entries)
  }, [api, root])
  useEffect(() => {
    load().catch((e) => fail(e.message))
  }, [load])
  useEffect(
    () => () => {
      if (image) URL.revokeObjectURL(image.url)
    },
    [image],
  )
  const run = async (fn, write = true) => {
    if (busy) return
    fail('')
    progress('Please wait…')
    try {
      await fn()
    } catch (e) {
      fail(e.message)
    } finally {
      if (write)
        try {
          await load()
          await refresh()
        } catch (e) {
          fail(e.message)
        }
      progress('')
    }
  }
  const save = (doc) =>
    run(async () => {
      await api(root + '/' + doc.id, 'PUT', doc)
      setEdit(null)
      show(null)
    })
  const upload = (files) =>
    run(async () => {
      const errors = []
      for (const [index, file] of [...files].entries()) {
        progress('Uploading ' + (index + 1) + ' of ' + files.length)
        try {
          if (file.size > 5242880 || !['image/jpeg', 'image/png'].includes(file.type))
            throw new Error('Select a JPEG or PNG up to 5 MB.')
          await api(root, 'POST', {
            file,
            metadata: { label: file.name, parentId: parent, date: day, category },
          })
        } catch (e) {
          errors.push(file.name + ' · ' + e.message)
        }
      }
      if (errors.length) fail(errors.join(' · '))
    })
  const view = (doc, download) =>
    run(async () => {
      const blob = await api(root + '/' + doc.id + (download ? '?download=1' : ''))
      const url = URL.createObjectURL(blob)
      if (download) {
        const a = document.createElement('a')
        a.href = url
        a.download = doc.label
        a.click()
        setTimeout(() => URL.revokeObjectURL(url), 5000)
      } else show({ url, label: doc.label })
    }, false)
  if (!entries) return <p role="status">{error || 'Loading documents…'}</p>
  const folders = entries.filter((e) => e.kind === 'folder' && !e.deleted)
  const current = folders.find((f) => f.id === parent)
  const visible = entries
    .filter(
      (e) =>
        e.deleted === bin &&
        (bin || term || year || e.parentId === parent) &&
        (!year || fy(e.date) === year) &&
        (e.label + ' ' + (e.category || '')).toLowerCase().includes(term.trim().toLowerCase()),
    )
    .sort((a, b) =>
      sort === 'name' ? a.label.localeCompare(b.label) : b.createdAt.localeCompare(a.createdAt),
    )
  const navigate = (id) => {
    go(id)
    filter('')
    pick('')
    trash(false)
    show(null)
    setEdit(null)
  }
  return (
    <div className="lr-docs">
      <div className="lr-buttons">
        <button className="lr-btn" onClick={() => navigate(null)}>
          All folders
        </button>
        {current && !bin && (
          <button className="lr-btn" onClick={() => navigate(current.parentId)}>
            ↑ {current.label}
          </button>
        )}
        <button
          className="lr-btn"
          aria-pressed={bin}
          onClick={() => {
            navigate(null)
            trash(!bin)
          }}
        >
          Removed
        </button>
        {!bin && (
          <button
            className="lr-btn"
            onClick={() => {
              const label = window.prompt('Folder name')
              if (label) run(() => api(root, 'POST', { kind: 'folder', parentId: parent, label }))
            }}
          >
            <FolderPlus size={16} />
            Folder
          </button>
        )}
      </div>
      {!bin && (
        <div
          className="lr-drop"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault()
            upload(e.dataTransfer.files)
          }}
        >
          <div className="lr-buttons">
            <select aria-label="Upload category" value={category} onChange={(e) => classify(e.target.value)}>
              {categories.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
            <input
              aria-label="Document date"
              type="date"
              value={day}
              onChange={(e) => dateFile(e.target.value)}
            />
            <input
              hidden
              type="file"
              multiple
              accept="image/jpeg,image/png"
              ref={picker}
              onChange={(e) => {
                upload(e.target.files)
                e.target.value = ''
              }}
            />
            <input
              hidden
              type="file"
              accept="image/jpeg,image/png"
              capture="environment"
              ref={camera}
              onChange={(e) => {
                upload(e.target.files)
                e.target.value = ''
              }}
            />
            <button className="lr-btn primary" disabled={!!busy} onClick={() => picker.current.click()}>
              <Upload size={15} />
              Upload
            </button>
            <button className="lr-btn" disabled={!!busy} onClick={() => camera.current.click()}>
              <Camera size={15} />
              Camera
            </button>
          </div>
          <p className="lr-note">
            Drop scans here · JPEG or PNG up to 5 MB and 20 megapixels. Scans are re-encoded without camera
            metadata. Keep your originals.
          </p>
        </div>
      )}
      <div className="lr-buttons">
        <label className="lr-search">
          <Search size={15} />
          <input
            placeholder="Find documents"
            aria-label="Find documents"
            value={term}
            onChange={(e) => filter(e.target.value)}
          />
        </label>
        <select aria-label="Financial year" value={year} onChange={(e) => pick(e.target.value)}>
          <option value="">All years</option>
          {[...new Set(entries.map((e) => fy(e.date)))].map((y) => (
            <option key={y}>{y}</option>
          ))}
        </select>
        <select aria-label="Sort files" value={sort} onChange={(e) => order(e.target.value)}>
          <option value="newest">Newest</option>
          <option value="name">Name</option>
        </select>
      </div>
      {error && (
        <p className="lr-error" role="alert">
          {error}
        </p>
      )}
      {busy && <p role="status">{busy}</p>}
      {image && (
        <div>
          <button className="lr-btn" onClick={() => show(null)}>
            <X size={16} />
            Close preview
          </button>
          <img alt={image.label} src={image.url} />
        </div>
      )}
      {!visible.length && <p className="lr-note">No matching files or folders.</p>}
      {visible.map((e) => (
        <div className="lr-file" key={e.id}>
          <div className="lr-buttons">
            {e.kind === 'file' ? <FileImage size={16} /> : <Folder size={16} />}
            <button
              className="lr-link"
              disabled={bin}
              onClick={() => (e.kind === 'file' ? view(e, false) : navigate(e.id))}
            >
              {e.label}
            </button>
            {bin ? (
              <button className="lr-btn" onClick={() => save({ ...e, deleted: false, parentId: null })}>
                Restore to root
              </button>
            ) : (
              <>
                {e.kind === 'file' && (
                  <button className="lr-btn" onClick={() => view(e, true)}>
                    Download
                  </button>
                )}
                <button className="lr-btn" onClick={() => setEdit(e)}>
                  Edit
                </button>
                <button
                  className="lr-btn"
                  onClick={() => {
                    if (window.confirm('Move to Removed? You can restore it later.'))
                      save({ ...e, deleted: true })
                  }}
                >
                  Remove
                </button>
              </>
            )}
          </div>
          <small>
            {[
              e.category,
              e.date ? date(e.date) : null,
              e.bytes ? Math.ceil(e.bytes / 1024) + ' KB' : null,
              e.verified ? 'Verified' : 'Unverified',
              'v' + e.version,
            ]
              .filter(Boolean)
              .join(' · ')}
          </small>
          {edit?.id === e.id && (
            <div className="lr-buttons">
              <input
                aria-label="File name"
                value={edit.label}
                onChange={(v) => setEdit({ ...edit, label: v.target.value })}
              />
              <select
                aria-label="Move to"
                value={edit.parentId || ''}
                onChange={(v) => setEdit({ ...edit, parentId: v.target.value || null })}
              >
                <option value="">Root</option>
                {folders
                  .filter((f) => f.id !== e.id)
                  .map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.label}
                    </option>
                  ))}
              </select>
              {e.kind === 'file' && (
                <>
                  <select
                    aria-label="Category"
                    value={edit.category || ''}
                    onChange={(v) => setEdit({ ...edit, category: v.target.value })}
                  >
                    {categories.map((c) => (
                      <option key={c}>{c}</option>
                    ))}
                  </select>
                  <input
                    aria-label="Dated"
                    type="date"
                    value={edit.date || ''}
                    onChange={(v) => setEdit({ ...edit, date: v.target.value })}
                  />
                  <label>
                    <input
                      type="checkbox"
                      checked={!!edit.verified}
                      onChange={(v) => setEdit({ ...edit, verified: v.target.checked })}
                    />
                    Verified
                  </label>
                </>
              )}
              <button className="lr-btn" onClick={() => save(edit)}>
                Save changes
              </button>
              <button className="lr-btn" onClick={() => setEdit(null)}>
                Cancel
              </button>
            </div>
          )}
        </div>
      ))}
      <details className="lr-section">
        <summary>Document checklist</summary>
        {[
          'Sanction',
          'Agreement',
          'Statement',
          ...(entries.some((e) => e.category === 'Closure & NOC') ? ['Closure & NOC'] : []),
        ].map((c) => (
          <p key={c}>
            {c} · {entries.some((e) => e.category === c && !e.deleted) ? 'On file' : 'Missing'}
          </p>
        ))}
      </details>
    </div>
  )
}
