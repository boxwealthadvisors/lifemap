// Remembers that a save was sent until its answer arrives, so a save cut off by the app closing can be settled next time.
// Only the save's random reference, whose plan it was for and when it was sent are kept. Never the plan's contents.
const DB = 'lifemap-saves'
const STORE = 'pending'
const KEEP = 20 * 86400000 // The server remembers a reference for 30 days.

function open() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'key' })
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error('blocked'))
  })
}

async function withStore(mode, work) {
  const db = await open()
  try {
    return await new Promise((resolve, reject) => {
      // "strict" waits for the disk, so the note is there even if the phone switches off right after.
      const tx = db.transaction(STORE, mode, { durability: 'strict' })
      const request = work(tx.objectStore(STORE))
      tx.oncomplete = () => resolve(request.result)
      tx.onabort = tx.onerror = () => reject(tx.error)
    })
  } finally {
    db.close()
  }
}

// Private browsing and some old WebViews refuse IndexedDB.
const spare = {
  all: () => { try { return JSON.parse(localStorage.getItem(DB)) || [] } catch { return [] } },
  set: (list) => { try { localStorage.setItem(DB, JSON.stringify(list)) } catch { /* no storage at all: this save has no note */ } },
}

export const pendingSaves = {
  async put(entry) {
    try { await withStore('readwrite', (s) => s.put(entry)) } catch { spare.set([...spare.all().filter((e) => e.key !== entry.key), entry]) }
  },
  async remove(key) {
    try { await withStore('readwrite', (s) => s.delete(key)) } catch { /* the entry can only be in the spare list */ }
    if (spare.all().some((e) => e.key === key)) spare.set(spare.all().filter((e) => e.key !== key))
  },
  async list() {
    let kept = []
    try { kept = await withStore('readonly', (s) => s.getAll()) } catch { /* use the spare list */ }
    return [...kept, ...spare.all()]
  },
}

// Saves this page is still working on. They are its own to finish, not something to recover.
const live = new Set()
const lockName = (key) => `lifemap-save-${key}`
const held = (key, work) => (globalThis.navigator?.locks ? navigator.locks.request(lockName(key), work) : work())

/** The note kept around one save. `owner` names who is signed in and whose plan it is. */
export function saveNotes(owner, store = pendingSaves, now = Date.now) {
  return {
    async begin(key) {
      live.add(key)
      await store.put({ key, owner, at: now() })
    },
    during: held,
    async end(key) {
      live.delete(key)
      await store.remove(key)
    },
    /** This page no longer looks after the save: the next one to open the plan will. */
    release: (key) => live.delete(key),
    /**
     * Ask the server about every save of this owner that never got an answer. It says whether the save was applied and, if
     * not, makes sure it never is. Nothing is sent again, and notes that belong to another sign-in are left alone.
     */
    async recover(settle) {
      const found = { applied: 0, dropped: 0, old: 0 }
      for (const { key, at, owner: whose } of await store.list()) {
        if (whose !== owner || live.has(key)) continue
        const ask = async () => {
          if (now() - at > KEEP) { found.old += 1 } else if ((await settle({ key })).applied) found.applied += 1
          else found.dropped += 1
          await store.remove(key)
        }
        if (!globalThis.navigator?.locks) await ask()
        // Another tab may be waiting for this very answer. It holds the lock while it does.
        else await navigator.locks.request(lockName(key), { ifAvailable: true }, (lock) => (lock ? ask() : null))
      }
      return found
    },
  }
}

export function recoveredText({ applied, dropped, old }) {
  if (dropped) return 'LifeMap closed before your last change was saved. It was not saved. Please enter it again.'
  if (old) return 'A change from some weeks ago was never confirmed. Please check your plan.'
  return applied ? 'LifeMap closed before your last change was confirmed. It was saved.' : ''
}
