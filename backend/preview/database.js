import { PGlite } from '@electric-sql/pglite'
import { readFile } from 'node:fs/promises'

// One embedded Postgres connection. Serialize scopes so BEGIN cannot interleave.
export async function syntheticPool() {
  const db = new PGlite()
  for (const path of ['loans/fixture', 'loans/migration', 'vault/migration']) {
    const sql = await readFile(new URL('../' + path + '.sql', import.meta.url), 'utf8')
    await db.exec(sql)
  }
  let tail = Promise.resolve()
  return {
    db,
    async connect() {
      const prior = tail
      let release
      tail = new Promise((resolve) => {
        release = resolve
      })
      await prior
      return { query: (sql, args) => db.query(sql, args), release }
    },
  }
}
