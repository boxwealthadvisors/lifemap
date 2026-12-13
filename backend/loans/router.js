import express from 'express'
import * as finance from '../../shared/finance/index.js'
import { documentRouter } from '../vault/router.js'
import { handleLoanError, inWorkspace, loanScope, positiveId } from './access.js'
import { getLoan, listLoans, saveLoan } from './register.js'
import { profileContext } from './context.js'
import { savedWork, savePreferences, saveImprovement, scenarioAssumptions } from './improvement.js'

export function createLoanRouter({ pool, localVault }) {
  const router = express.Router()
  router.use(loanScope(pool))
  // Only the isolated preview injects a temporary vault. Production storage is disabled.
  router.use('/loans/:id/documents', documentRouter(pool,localVault?.local ? localVault : { keyHex: '' }))

  function run(write, handler) {
    return async (req, res) => {
      try {
        const scope = req.loanScope
        const response = await inWorkspace(pool, scope, write, async db =>
          handler(db, scope, req))
        res.json(response)
      } catch (error) {
        handleLoanError(error, res)
      }
    }
  }
  const portfolio = async (db, userId, counts = false) => ({
    loans: await listLoans(db,userId,counts), context: await profileContext(db,userId),
  })
  router.get('/',run(false, async (db,scope) => {
    const data = await portfolio(db,scope.userId,true)
    return { ...data, ...await savedWork(db,scope,data), documentsEnabled: localVault?.local === true }
  }))
  router.get('/loans/:id',run(false,(db,s,req) => getLoan(db,s.userId,req.params.id)))
  router.post('/loans',run(true,(db,s,req) => saveLoan(db,s,req.body)))
  router.put('/loans/:id',run(true,(db,s,req) => saveLoan(db,s,req.body,req.params.id)))
  router.put('/preferences',run(true,(db,s,req) => savePreferences(db,s,req.body)))

  for (const kind of ['actions','scenarios']) {
    const save = run(true, async (db,s,req) => saveImprovement(db,s,kind,req.body,req.params.id,false,
      kind === 'scenarios' ? await portfolio(db,s.userId) : null))
    router.post('/' + kind,save)
    router.put('/' + kind + '/:id',save)
    router.delete('/' + kind + '/:id',run(true,(db,s,req) => saveImprovement(db,s,kind,
      { version: positiveId(req.query.version) },req.params.id,true)))
  }

  // Do not accept client-provided loan data, links or income for account-level calculations.
  router.get('/loans/:id/projection',run(false,async (db,s,req) =>
    finance.project(await getLoan(db,s.userId,req.params.id),await profileContext(db,s.userId))))
  for (const path of ['analytics','opportunities']) {
    router.get('/' + path,run(false,async (db,s,req) => {
      const { loans,context } = await portfolio(db,s.userId)
      context.includePlanned = req.query.includePlanned === 'true'
      return path === 'analytics' ? finance.analyse(loans,context) : finance.opportunities(loans,context)
    }))
  }
  router.post('/simulate',run(false, async (db,s,req) => {
    const { loans,context } = await portfolio(db,s.userId)
    return finance.simulate(loans,context,scenarioAssumptions(req.body?.assumptions,loans))
  }))
  return router
}
