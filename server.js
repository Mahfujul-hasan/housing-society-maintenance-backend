import fs from 'node:fs'

import jsonServer from 'json-server'

import { config } from './src/config.js'
import { buildApi } from './src/app.js'
import { startJobs } from './src/domain/jobs.js'
import { seedDatabase } from './seed/seed.js'

if (!fs.existsSync(config.dbFile)) {
  console.log(`[mock-api] ${config.dbFile} not found — seeding a fresh database…`)
  seedDatabase(config.dbFile)
}

const app = jsonServer.create()
const router = jsonServer.router(config.dbFile)

// json-server defaults: CORS, request logger, static files (public/, incl. uploads), no-cache.
app.use(jsonServer.defaults({ static: config.publicDir, logger: config.logRequests }))
app.use(jsonServer.bodyParser)
app.use(config.apiPrefix, buildApi(router.db))

// Raw json-server CRUD over every collection — handy for inspecting data while developing.
// It bypasses auth and business rules, so it must never exist in a real deployment.
if (config.exposeRawDb) app.use('/__db', router)

const server = app.listen(config.port, () => {
  console.log(`[mock-api] REST API    http://localhost:${config.port}${config.apiPrefix}`)
  if (config.exposeRawDb) console.log(`[mock-api] raw db      http://localhost:${config.port}/__db  (dev only, unauthenticated)`)
  console.log('[mock-api] demo login  admin@society.test / password123  (see README for every role)')
})

const stopJobs = startJobs(config.jobsIntervalMs)

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    stopJobs()
    server.close(() => process.exit(0))
  })
}
