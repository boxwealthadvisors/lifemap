import pg from 'pg'
import dotenv from 'dotenv'
import { fileURLToPath } from 'node:url'
import { databaseConfig } from './runtime.js'

if (process.env.NODE_ENV !== 'production' && process.env.RENDER !== 'true') {
  dotenv.config({ path: fileURLToPath(new URL('../.env', import.meta.url)) })
  dotenv.config()
}

// Keep the pg driver API intact. SQL, bound values and server errors can all contain client data.
const pool = new pg.Pool(databaseConfig(process.env))
pool.on('error', () => console.error('[db] idle connection failed'))
export default pool
