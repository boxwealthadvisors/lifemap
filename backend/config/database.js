import pg from 'pg'
import dotenv from 'dotenv'
import { fileURLToPath } from 'node:url'
import { databaseConfig, guardPool } from './runtime.js'

if (process.env.NODE_ENV !== 'production' && process.env.RENDER !== 'true') {
  dotenv.config({ path: fileURLToPath(new URL('../.env', import.meta.url)) })
  dotenv.config()
}

// Keep the pg driver API intact. SQL, bound values and server errors can all contain client data.
const pool = guardPool(new pg.Pool(databaseConfig(process.env)))
export default pool
