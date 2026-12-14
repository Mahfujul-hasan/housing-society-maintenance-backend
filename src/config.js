import path from 'node:path'
import { fileURLToPath } from 'node:url'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

try {
  process.loadEnvFile(path.join(rootDir, '.env'))
} catch {
  // .env is optional; defaults below are enough for local development.
}

const env = process.env

function int(value, fallback) {
  const parsed = Number.parseInt(value ?? '', 10)
  return Number.isFinite(parsed) ? parsed : fallback
}

export const config = {
  rootDir,
  port: int(env.PORT, 4000),
  apiPrefix: '/api/v1',
  dbFile: path.resolve(rootDir, env.DB_FILE ?? 'db.json'),
  publicDir: path.join(rootDir, 'public'),
  uploadDir: path.join(rootDir, 'public', 'uploads'),
  /** Artificial latency so loading states are visible during development. */
  delayMs: int(env.MOCK_DELAY_MS, 0),
  logRequests: env.LOG_REQUESTS !== 'false',
  /** Unauthenticated raw json-server router at /__db — development only. */
  exposeRawDb: env.EXPOSE_RAW_DB !== 'false',
  /** How often background jobs (maintenance generation, escalation) run. 0 disables. */
  jobsIntervalMs: int(env.JOBS_INTERVAL_MS, 60_000),
  accessTokenTtlSec: int(env.ACCESS_TOKEN_TTL_SEC, 60 * 60),
  refreshTokenTtlSec: int(env.REFRESH_TOKEN_TTL_SEC, 7 * 24 * 60 * 60),
  pagination: { defaultLimit: 20, maxLimit: 100 },
  upload: {
    maxBytes: 5 * 1024 * 1024,
    allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'application/pdf'],
  },
}
