import express from 'express';
import rateLimit from 'express-rate-limit';
import { body, validationResult } from 'express-validator';
import pool from '../config/database.js';
import { classifyExpense } from '../lib/expenseClassification.js';
import { CORE_COLUMN_DEFINITIONS } from '../constants/columns.js';
import { LoanError, handleLoanError, inWorkspace, positiveId, requireLoan } from '../loans/access.js';
import { personalPlan, planAmounts, planSchedules } from '../loans/register.js';
import { logActivity, softDeleteRegisterRow } from '../lib/security.js';
import { unclearFraction } from '../../shared/finance/rates.js';
import { confirmTotals, correctTotals, recordTotalWrite, reviewTotals, totalsEstablished } from '../lib/assetTotals.js';
import {
  afterRowChange, checkLinks, defaultProfile, ensureAssetTag, householdVersions, lockLegacyRow, mergeExtras, outdated,
  refuseWholeForm, requireCurrentRow, savePlanChanges, settlePlanChange, syncLegacyRepayment, syncPremium, versionOf,
} from '../lib/planChanges.js';

const router = express.Router();

// Driver diagnostics can include SQL, request values, or entire financial records.
const dbErrorCode = (error) => typeof error?.code === 'string' && /^[A-Z0-9]{5}$/.test(error.code) ? error.code : 'ERROR';
const fieldErrors = (errors) => errors.array().map(({ type, msg, path, location }) => ({ type, msg, path, location }));

// Share the workspace's owner lock. A legacy write must either finish before the first
// register edit (which bumps/checks the version), or see the managed row and stop.
const scopeOf = (req) => ({
  userId: req.user.id,
  actorId: req.admin?.id ?? req.user.id,
  role: req.admin?.role ?? 'client',
  label: (req.admin ? req.admin.username : req.user.email) ?? null,
});

async function writeLegacyPlan(req, res, work) {
  const scope = scopeOf(req);
  try {
    const result = await inWorkspace(pool, scope, true, db => work(db, scope));
    res.status(req.method === 'POST' ? 201 : 200).json(result);
  } catch (error) {
    handleLoanError(error, res);
  }
}

// Authentication and staff assignment are upstream. Reject conflicting client hints
// at this boundary before any data changes or outbound requests.
router.use((req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  if (req.body != null && (typeof req.body !== 'object' || Array.isArray(req.body)))
    return res.status(400).json({ error: 'Expected a record.' });
  if (!req.user?.id) return res.status(401).json({ error: 'Please sign in.' });
  if (req.admin && !['admin', 'super_admin'].includes(req.admin.role))
    return res.status(403).json({ error: 'Access denied.' });
  try {
    const ownerId = positiveId(req.user.id);
    for (const source of [req.body, req.query]) {
      for (const field of ['userId', 'user_id', 'ownerId', 'owner_id']) {
        if (source?.[field] != null) requireLoan(positiveId(source[field]) === ownerId, 'Access denied.', 403);
      }
    }
  } catch (error) {
    return handleLoanError(error, res);
  }
  next();
});

for (const param of ['profileId', 'goalId', 'expenseId', 'loanId', 'assetId', 'tagId', 'columnId', 'insuranceId', 'categoryId']) {
  router.param(param, (req, res, next, id) => {
    try {
      positiveId(id);
    } catch (error) {
      return handleLoanError(error, res);
    }
    next();
  });
}

// Single-row routes check the row's version too, so a stale copy cannot overwrite or remove a newer row.
const lockOwned = async (db, req, table, id) => {
  const values = { ...req.body };
  if (values.expiry !== undefined) values.expiry = isoDateOrNull(values.expiry);
  const row = await lockLegacyRow(db, req.user.id, table, positiveId(id), { remove: req.method === 'DELETE', values });
  await requireCurrentRow(db, req, table, id);
  return row;
};
const lockPlain = async (db, req, table, id, label) => {
  const { rows } = await db.query(`SELECT to_jsonb(r) AS row FROM ${table} r WHERE id=$1 AND user_id=$2 FOR UPDATE`, [id, req.user.id]);
  requireLoan(rows.length, label + ' not found', 404);
  await requireCurrentRow(db, req, table, id);
  return rows[0].row;
};
const withVersion = async (db, table, id) =>
  (await db.query(`SELECT *, ${versionOf('r')} AS row_version FROM ${table} r WHERE id=$1`, [id])).rows[0];
const savedRow = async (db, table, id) =>
  (await db.query(`SELECT to_jsonb(r) AS row FROM ${table} r WHERE id=$1`, [id])).rows[0].row;

// ---------- Activity log: plan_edit ----------
// Every successful create / update / delete on a client's plan is logged, whether the client or their
// advisor made it. Plural aliases are re-dispatched through this router, so we only hook a request once.
const PLAN_EDIT_TARGETS = {
  profile: 'profile',
  goal: 'goal',
  goals: 'goal',
  expense: 'expense',
  expenses: 'expense',
  loan: 'loan',
  loans: 'loan',
  asset: 'asset',
  assets: 'asset',
  'work-asset': 'work_asset',
  'work-assets': 'work_asset',
  'planned-loan': 'planned_loan',
  'planned-loans': 'planned_loan',
  insurance: 'insurance',
  insurances: 'insurance',
};
const PLAN_EDIT_OPS = { POST: 'create', PUT: 'update', PATCH: 'update', DELETE: 'delete' };

const idFromResponse = (body) => {
  if (!body || typeof body !== 'object') return null;
  if (Number.isInteger(Number(body.id)) && body.id !== null) return Number(body.id);
  for (const value of Object.values(body)) {
    if (value && typeof value === 'object' && !Array.isArray(value) && value.id != null) {
      const n = Number(value.id);
      if (Number.isInteger(n)) return n;
    }
  }
  return null;
};

const logPlanEdit = async ({ req, target, op, rowId }) => {
  try {
    const clientId = Number(req.user?.id);
    if (!clientId) return;
    const owner = await pool.query('SELECT admin_id FROM "user" WHERE id = $1', [clientId]);
    const teamAdminId = owner.rows[0]?.admin_id || null;
    const byStaff = Boolean(req.admin);
    await logActivity({
      actorRole: byStaff ? req.admin.role : 'client',
      actorId: byStaff ? req.admin.id : clientId,
      actorLabel: byStaff ? req.admin.username : (req.user.email || null),
      action: 'plan_edit',
      targetType: target,
      targetId: rowId,
      teamAdminId,
      meta: { op, clientId, by: byStaff ? req.admin.role : 'client' },
    });
  } catch (error) {
    console.error('plan_edit log failed', dbErrorCode(error));
  }
};

router.use((req, res, next) => {
  const op = PLAN_EDIT_OPS[req.method];
  if (!op || req._planEditHooked) return next();
  const match = req.path.toLowerCase().match(/^\/([a-z-]+)(?:\/(\d+))?\/?$/);
  const target = match && Object.hasOwn(PLAN_EDIT_TARGETS, match[1]) ? PLAN_EDIT_TARGETS[match[1]] : null;
  if (!target) return next();
  req._planEditHooked = true;

  let createdId = null;
  const originalJson = res.json.bind(res);
  res.json = (body) => {
    if (!match[2]) createdId = idFromResponse(body);
    return originalJson(body);
  };
  res.on('finish', () => {
    if (res.statusCode < 200 || res.statusCode >= 300) return;
    const rowId = match[2] ? Number(match[2]) : createdId;
    logPlanEdit({ req, target, op, rowId });
  });
  next();
});

// Soft delete: copy the row into deleted_items (restorable by a super admin for 90 days), then remove it
// from the live table so the plan stays clean.
const archiveRow = (req, table, id, db) => softDeleteRegisterRow({
  table,
  id,
  deletedByRole: req.admin ? req.admin.role : 'client',
  deletedById: req.admin ? req.admin.id : req.user.id,
  reason: req.admin ? 'Deleted by staff from the client plan' : 'Deleted by client',
}, db);

// Authorize, archive and delete under one lock. Tables are hard-coded by each caller.
function deletePlanRow(req, res, register, table, id, label) {
  return writeLegacyPlan(req, res, async (db, scope) => {
    const before = await lockPlain(db, req, table, id, label);
    await archiveRow(req, table, id, db);
    await afterRowChange(db, scope, register, before, null);
    return { message: label + ' deleted successfully' };
  });
}

// Admin context contains the checked client, so the path must agree with it too.
const checkUserAccess = (req, userId) => {
  return req.user && String(req.user.id) === String(userId);
};

const DEFAULT_ASSET_TAGS = ['Investment', 'Personal', 'Emergency', 'Retirement'];
const EXPENSE_FREQUENCIES = ['Monthly', 'Quarterly', 'Yearly', 'Annually', 'Half-yearly', 'Semi-Annually', 'Weekly', 'Fortnightly'];
const INSURANCE_FREQUENCIES = ['Monthly', 'Quarterly', 'Yearly', 'Annually', 'Annual', 'Half-yearly', 'Semi-Annually'];
const INSURANCE_COLUMNS = ['policy_type', 'cover', 'premium', 'frequency', 'provider', 'policy_number', 'start_date', 'end_date', 'notes'];

const isoDateOrNull = (value) => {
  if (value == null || value === '') return null;
  const s = String(value).trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const t = Date.parse(s);
  if (!Number.isFinite(t)) return null;
  return new Date(t).toISOString().slice(0, 10);
};

const normalizeInsuranceFrequency = (value) => {
  const k = String(value || 'Yearly').trim().toLowerCase();
  if (k === 'monthly') return 'Monthly';
  if (k === 'quarterly') return 'Quarterly';
  if (k === 'half-yearly' || k === 'semi-annually' || k === 'semi annually') return 'Half-yearly';
  return 'Yearly';
};

// These single-row routes take a fraction (0.06) and, as they always have, a percentage above 1 (6). A figure from 0.2 to 1
// could be either 0.5% or 50%, so it is refused instead of guessed. The app saves rates through /plan-changes.
const asDecimalRate = (value, fallback = 0.06) => {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Number(value);
  requireLoan(Number.isFinite(n) && Math.abs(n) <= 100, 'Check the yearly rate and try again.');
  requireLoan(!unclearFraction(n), `A yearly rate of ${n} is unclear. Send 0.005 for 0.5%, or 50 for 50%.`);
  return Math.abs(n) > 1 ? n / 100 : n;
};

// All client-supplied profile references are resolved under the checked owner.
const ownedProfileId = async (db, req) => {
  const choices = [req.body.profile_id, req.body.profileId].filter(id => id != null && id !== '').map(positiveId);
  const selected = choices[0] ?? null;
  requireLoan(choices.every(id => id === selected), 'Conflicting profile references.');
  const { rows } = await db.query(
    'SELECT id FROM financial_profile WHERE user_id=$1 AND ($2::int IS NULL OR id=$2) ORDER BY created_at DESC LIMIT 1',
    [req.user.id, selected]
  );
  requireLoan(!selected || rows.length, 'Profile unavailable.', 403);
  return rows[0]?.id ?? null;
};

const asJson = (value) => {
  if (value == null) return '{}';
  return typeof value === 'string' ? value : JSON.stringify(value);
};

// Numeric columns reject '' from the register, so blank cells must land as NULL.
const numOrNull = (value) => {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

// Older schemas lack some columns. The savepoint keeps the surrounding transaction usable for the shorter insert.
const insertOr = async (db, full, core) => {
  await db.query('SAVEPOINT columns');
  try {
    return await full();
  } catch (error) {
    if (error.code !== '42703') throw error;
    await db.query('ROLLBACK TO SAVEPOINT columns');
    console.warn('Insert with extra columns failed, retrying core columns:', dbErrorCode(error));
    return core();
  }
};

const insertAssetRow = async (db, { userId, profileId, name, tag, currentValue, customData, extras }) => {
  const json = asJson(customData);
  return insertOr(db, () => db.query(
      `INSERT INTO assets (
         user_id, profile_id, name, tag, current_value, custom_data,
         category, sip_amount, sip_frequency, sip_expiry_date, expected_return,
         maturity_date, maturity_value, income_amount, income_start_date, income_end_date, notes, start_date
       ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18) RETURNING *`,
      [
        userId,
        profileId,
        name,
        tag,
        currentValue || 0,
        json,
        extras.category || null,
        extras.sip_amount ?? 0,
        extras.sip_frequency || 'Monthly',
        extras.sip_expiry_date || null,
        extras.expected_return ?? null,
        extras.maturity_date || null,
        numOrNull(extras.maturity_value),
        numOrNull(extras.income_amount),
        extras.income_start_date || null,
        extras.income_end_date || null,
        extras.notes || null,
        extras.start_date || null,
      ]
    ), () => db.query(
      `INSERT INTO assets (user_id, profile_id, name, tag, current_value, custom_data)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb) RETURNING *`,
      [userId, profileId, name, tag, currentValue || 0, json]
    ));
};

const insertWorkAssetRow = async (db, { userId, profileId, stream, amount, growthRate, endAge, notes, color }) => {
  const rate = asDecimalRate(growthRate, 0.05);
  const end = Number.isFinite(Number(endAge)) && Number(endAge) > 0 ? Number(endAge) : 65;
  return insertOr(db, () => db.query(
      `INSERT INTO work_assets (user_id, profile_id, stream, amount, growth_rate, end_age, notes, color)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [userId, profileId, stream || 'Income stream', amount || 0, rate, end, notes || null, color || null]
    ), () => db.query(
      `INSERT INTO work_assets (user_id, profile_id, stream, amount, growth_rate, end_age)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [userId, profileId, stream || 'Income stream', amount || 0, rate, end]
    ));
};

const isAllowedAssetTag = (tag) => Boolean(tag && String(tag).trim());

// Source preference management
router.get('/source-preferences', async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT component, source FROM user_source_preferences WHERE user_id = $1',
      [req.user.id]
    );
    
    const preferences = Object.create(null);
    result.rows.forEach(row => {
      preferences[row.component] = row.source;
    });
    
    res.json({ preferences });
  } catch (error) {
    console.error('Error fetching source preferences:', dbErrorCode(error));
    res.status(500).json({ error: 'Failed to fetch source preferences' });
  }
});

router.post('/source-preferences', [
  body('component').isIn(['assets', 'income', 'loans', 'expenses', 'goals']),
  body('source').isInt({ min: 0, max: 1 })
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: 'Validation failed', details: fieldErrors(errors) });
    }

    const { component, source } = req.body;

    await pool.query(`
      INSERT INTO user_source_preferences (user_id, component, source, updated_at)
      VALUES ($1, $2, $3, NOW())
      ON CONFLICT (user_id, component)
      DO UPDATE SET source = $3, updated_at = NOW()
    `, [req.user.id, component, source]);

    res.json({ success: true, component, source });
  } catch (error) {
    console.error('Error updating source preference:', dbErrorCode(error));
    res.status(500).json({ error: 'Failed to update source preference' });
  }
});

// Financial Profile routes
router.post('/profile', [
  body('age').isInt({ min: 16, max: 100 }),
  body('current_annual_gross_income').optional().isFloat({ min: 0 }),
  body('work_tenure_years').optional().isInt({ min: 0, max: 80 }),
  body('total_asset_gross_market_value').optional().isFloat({ min: 0 }),
  body('total_loan_outstanding_value').optional().isFloat({ min: 0 }),
  body('lifespan_years').optional().isInt({ min: 40, max: 120 }),
  body('income_growth_rate').optional().isFloat({ min: 0, max: 1 }),
  body('asset_growth_rate').optional().isFloat({ min: 0, max: 1 }),
  body('inflation_rate').optional().isFloat({ min: 0, max: 1 }),
  body('equity_growth_rate').optional().isFloat({ min: 0, max: 1 }),
  body('debt_growth_rate').optional().isFloat({ min: 0, max: 1 }),
  body('personal_asset_value').optional().isFloat({ min: 0 }),
  body('household').optional()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: 'Validation failed', details: fieldErrors(errors) });
    }

    // Filter out undefined values for dynamic query
    const filteredBody = Object.fromEntries(
      Object.entries(req.body).filter(([_, value]) => value !== undefined)
    );

    const { age, current_annual_gross_income, work_tenure_years,
      total_asset_gross_market_value, total_loan_outstanding_value,
      lifespan_years, income_growth_rate, asset_growth_rate,
      inflation_rate, equity_growth_rate, debt_growth_rate, personal_asset_value, household
    } = filteredBody;

    const fields = [];
    const values = [];
    let paramCount = 1;

    fields.push('user_id'); values.push(req.user.id);
    if (age !== undefined) { fields.push('age'); values.push(age); }
    if (current_annual_gross_income !== undefined) { fields.push('current_annual_gross_income'); values.push(current_annual_gross_income); }
    if (work_tenure_years !== undefined) { fields.push('work_tenure_years'); values.push(work_tenure_years); }
    if (total_asset_gross_market_value !== undefined) { fields.push('total_asset_gross_market_value'); values.push(total_asset_gross_market_value); }
    if (total_loan_outstanding_value !== undefined) { fields.push('total_loan_outstanding_value'); values.push(total_loan_outstanding_value); }
    if (lifespan_years !== undefined) { fields.push('lifespan_years'); values.push(lifespan_years); }
    if (income_growth_rate !== undefined) { fields.push('income_growth_rate'); values.push(income_growth_rate); }
    if (asset_growth_rate !== undefined) { fields.push('asset_growth_rate'); values.push(asset_growth_rate); }
    if (inflation_rate !== undefined) { fields.push('inflation_rate'); values.push(inflation_rate); }
    if (equity_growth_rate !== undefined) { fields.push('equity_growth_rate'); values.push(equity_growth_rate); }
    if (debt_growth_rate !== undefined) { fields.push('debt_growth_rate'); values.push(debt_growth_rate); }
    if (personal_asset_value !== undefined) { fields.push('personal_asset_value'); values.push(personal_asset_value); }
    if (household !== undefined) { fields.push('household'); values.push(asJson(household)); }
    fields.push('created_at'); values.push('NOW()');

    const placeholders = fields.map((_, index) => `$${index + 1}`).join(', ');
    const query = `INSERT INTO financial_profile (${fields.join(', ')}) VALUES (${placeholders}) RETURNING *`;

    const result = await inWorkspace(pool, scopeOf(req), true, async (db) => {
      // Two devices opening a new plan must not end up with two profiles.
      const { rows } = await db.query('SELECT 1 FROM financial_profile WHERE user_id=$1 LIMIT 1', [req.user.id]);
      requireLoan(!rows.length, 'This plan already has a profile. Reload and try again.', 409);
      // A profile can be missing while its assets remain. A first total may only be given to a plan that never had one.
      if (Number(total_asset_gross_market_value) || Number(personal_asset_value))
        requireLoan(!(await totalsEstablished(db, req.user.id)), 'This plan already has assets. Reload the page and set the total there.', 409);
      return db.query(query, values);
    });

    res.status(201).json({
      message: 'Financial profile created successfully',
      profile: result.rows[0]
    });
  } catch (error) {
    if (error instanceof LoanError) return handleLoanError(error, res);
    console.error('Profile creation error:', dbErrorCode(error));
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/profile/:userId', async (req, res) => {
  try {
    const { userId } = req.params;
    
    if (!checkUserAccess(req, userId)) {
      return res.status(403).json({ error: 'Access denied' });
    }

    let result = await pool.query(
      'SELECT * FROM financial_profile WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1',
      [userId]
    );

    // If no profile exists, create a default one. Several screens ask at once, so check again under the lock.
    if (result.rows.length === 0) {
      result = await inWorkspace(pool, scopeOf(req), true, async (db) => {
        const existing = await db.query('SELECT * FROM financial_profile WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1', [userId]);
        if (existing.rows.length) return existing;
        return db.query(
          `INSERT INTO financial_profile (user_id, age, current_annual_gross_income, work_tenure_years,
           total_asset_gross_market_value, total_loan_outstanding_value, lifespan_years,
           income_growth_rate, asset_growth_rate, inflation_rate, created_at)
           VALUES ($1, 32, 0, 28, 0, 0, 85, 0.08, 0.11, 0.06, NOW()) RETURNING *`, [userId]);
      });
    }

    res.json({ profile: { ...result.rows[0], household_versions: householdVersions(result.rows[0].household) } });
  } catch (error) {
    console.error('Profile fetch error:', dbErrorCode(error));
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.put('/profile/:profileId', [
  body('age').optional().isInt({ min: 16, max: 100 }),
  body('current_annual_gross_income').optional().isFloat({ min: 0 }),
  body('work_tenure_years').optional().isInt({ min: 0, max: 80 }),
  body('total_asset_gross_market_value').optional().isFloat({ min: 0 }),
  body('total_loan_outstanding_value').optional().isFloat({ min: 0 }),
  body('lifespan_years').optional().isInt({ min: 40, max: 120 }),
  body('income_growth_rate').optional().isFloat({ min: 0, max: 1 }),
  body('asset_growth_rate').optional().isFloat({ min: 0, max: 1 }),
  body('inflation_rate').optional().isFloat({ min: 0, max: 1 }),
  body('equity_growth_rate').optional().isFloat({ min: 0, max: 1 }),
  body('debt_growth_rate').optional().isFloat({ min: 0, max: 1 }),
  body('personal_asset_value').optional().isFloat({ min: 0 }),
  body('expected_total').optional().isFloat({ min: 0 }),
  body('expected_personal').optional().isFloat({ min: 0 }),
  body('household').optional()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: 'Validation failed', details: fieldErrors(errors) });
    }

    const { profileId } = req.params;
    const updates = [];
    const values = [];
    let paramCount = 1;

    const allowed = new Set([
      'age', 'current_annual_gross_income', 'work_tenure_years',
      'total_asset_gross_market_value', 'total_loan_outstanding_value',
      'lifespan_years', 'income_growth_rate', 'asset_growth_rate',
      'inflation_rate', 'equity_growth_rate', 'debt_growth_rate', 'personal_asset_value', 'household'
    ]);
    Object.entries(req.body).forEach(([key, value]) => {
      if (value !== undefined && allowed.has(key)) {
        updates.push(`${key} = $${paramCount}`);
        values.push(key === 'household' ? asJson(value) : value);
        paramCount++;
      }
    });

    if (updates.length === 0) {
      return res.status(400).json({ error: 'No fields to update' });
    }

    values.push(profileId, req.user.id);
    const query = `UPDATE financial_profile SET ${updates.join(', ')}, updated_at = NOW() WHERE id = $${paramCount} AND user_id = $${paramCount + 1} RETURNING *`;
    const { expected_total, expected_personal, total_asset_gross_market_value, personal_asset_value } = req.body;
    // The family list and these groups of fields were only ever sent as whole forms, which may be old copies.
    // Current apps save them through /plan-changes with the values they started from.
    const forms = [['household'], ['current_annual_gross_income', 'income_growth_rate', 'work_tenure_years'], ['equity_growth_rate', 'debt_growth_rate', 'inflation_rate']];
    if (forms.some(form => form.every(field => req.body[field] !== undefined))) throw outdated();
    const result = await inWorkspace(pool, scopeOf(req), true, async (db) => {
      const { rows } = await db.query('SELECT * FROM financial_profile WHERE id=$1 AND user_id=$2 FOR UPDATE', [profileId, req.user.id]);
      requireLoan(rows.length, 'Financial profile not found', 404);
      // The server moves the totals with each asset. Up to v0.4 the app did it, from figures that could be out of date,
      // so the same reduction could be taken off twice. Repeating the saved total is harmless. Anything else has to be a
      // total a person typed, checked against the one they saw. Only a plan that never had assets or a total takes a first
      // figure without that check: a saved 0 after the last asset was removed is a total like any other.
      const saved = [rows[0].total_asset_gross_market_value, rows[0].personal_asset_value].map(v => Number(v || 0));
      const asked = [total_asset_gross_market_value, personal_asset_value];
      const equal = (a, b) => Math.abs(Number(a) - b) < 0.005;
      if (asked.some((v, i) => v !== undefined && !equal(v, saved[i])) && await totalsEstablished(db, req.user.id)) {
        requireLoan(req.body.typed_totals === true,
          'The plan total already includes your asset changes, so this older copy of LifeMap cannot change it. Reload the page or install the latest app.', 409);
        requireLoan([expected_total, expected_personal].every((v, i) => v !== undefined && equal(v, saved[i])),
          'The asset total changed somewhere else. Reload and try again.', 409);
      }
      const updated = await db.query(query, values);
      if (total_asset_gross_market_value !== undefined || personal_asset_value !== undefined)
        await recordTotalWrite(db, scopeOf(req), rows[0], updated.rows[0]);
      return updated;
    });

    res.json({
      message: 'Profile updated successfully',
      profile: result.rows[0]
    });
  } catch (error) {
    if (error instanceof LoanError) return handleLoanError(error, res);
    console.error('Profile update error:', dbErrorCode(error));
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Goals routes (singular)
router.post('/goal', [
  body('name').optional().trim(),
  body('target_amount').optional().isNumeric(),
  body('target_year').optional().isInt(),
  body('target_date').optional().isISO8601(),
  body('term').optional().isIn(['ST', 'LT']),
  body('recommended_allocation').optional().trim(),
  body('funding_source').optional().trim(),
  body('on_track').optional().isBoolean(),
  body('custom_data').optional().isObject(),
  body('category').optional().trim(),
  body('flexibility').optional().trim(),
  body('span_years').optional().isInt({ min: 0 }),
  body('inflation_pct').optional().isFloat({ min: 0 }),
  body('target_age').optional().isInt({ min: 0, max: 120 }),
  body('notes').optional().trim()
], async (req, res) => {
  try {
    
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: 'Validation failed', details: fieldErrors(errors) });
    }

    // Map Life Sheet fields to LifeMaps schema
    const name = req.body.name ?? req.body.description ?? null;
    const target_amount = req.body.target_amount ?? req.body.amount ?? null;
    const target_date = req.body.target_date ?? null;
    const target_year = req.body.target_year ?? req.body.targetYear ?? null;
    const term = req.body.term ?? 'LT';
    const recommended_allocation = req.body.recommended_allocation ?? null;
    const funding_source = req.body.funding_source ?? null;
    const on_track = req.body.on_track ?? false;
    
    // Build dynamic query for goal creation
    const fields = ['user_id'];
    const values = [req.user.id];

    const profileId = await ownedProfileId(pool, req);
    if (profileId) {
      fields.push('profile_id');
      values.push(profileId);
    }

    if (name !== null && name !== undefined) { fields.push('name'); values.push(name); }
    if (target_amount !== null && target_amount !== undefined) { fields.push('target_amount'); values.push(target_amount); }
    if (target_date !== null && target_date !== undefined) { fields.push('target_date'); values.push(target_date); }
    if (target_year !== null && target_year !== undefined) { fields.push('target_year'); values.push(target_year); }
    if (term !== null && term !== undefined) { fields.push('term'); values.push(term); }
    if (recommended_allocation !== null && recommended_allocation !== undefined) { fields.push('recommended_allocation'); values.push(recommended_allocation); }
    if (funding_source !== null && funding_source !== undefined) { fields.push('funding_source'); values.push(funding_source); }
    if (on_track !== null && on_track !== undefined) { fields.push('on_track'); values.push(on_track); }
    if (req.body.custom_data !== null && req.body.custom_data !== undefined) { fields.push('custom_data'); values.push(req.body.custom_data); }
    if (req.body.category != null) { fields.push('category'); values.push(req.body.category); }
    if (req.body.flexibility != null) { fields.push('flexibility'); values.push(req.body.flexibility); }
    if (req.body.span_years != null) { fields.push('span_years'); values.push(req.body.span_years); }
    if (req.body.inflation_pct != null) { fields.push('inflation_pct'); values.push(req.body.inflation_pct); }
    if (req.body.target_age != null) { fields.push('target_age'); values.push(req.body.target_age); }
    if (req.body.notes != null) { fields.push('notes'); values.push(req.body.notes); }

    const placeholders = fields.map((_, index) => `$${index + 1}`).join(', ');
    refuseWholeForm(req, 'financial_goal');
    const query = `INSERT INTO financial_goal (${fields.join(', ')}) VALUES (${placeholders}) RETURNING *`;
    
    const result = await inWorkspace(pool, scopeOf(req), true, async (db) => {
      const links = fields.indexOf('custom_data');
      if (links >= 0) values[links] = await checkLinks(db, req.user.id, 'goals', values[links]);
      const goal = await withVersion(db, 'financial_goal', (await db.query(query, values)).rows[0].id);
      await afterRowChange(db, scopeOf(req), 'goals', null, goal);
      return { rows: [goal] };
    });

    res.status(201).json({
      message: 'Financial goal created successfully',
      goal: result.rows[0]
    });
  } catch (error) {
    handleLoanError(error, res);
  }
});

router.get('/goal/:userId', async (req, res) => {
  try {
    const { userId } = req.params;
    
    if (!checkUserAccess(req, userId)) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const result = await pool.query(
      `SELECT *, ${versionOf('r')} AS row_version FROM financial_goal r WHERE user_id = $1 ORDER BY created_at DESC`,
      [userId]
    );

    // Map database fields to frontend field names
    const mappedGoals = result.rows.map(goal => ({
      ...goal,
      id: goal.id,
      name: goal.name,
      description: goal.name,
      amount: goal.target_amount,
      target_amount: goal.target_amount,
      targetYear: goal.target_year,
      target_year: goal.target_year,
      custom_data: goal.custom_data || {},
      category: goal.category,
      flexibility: goal.flexibility,
      span_years: goal.span_years,
      inflation_pct: goal.inflation_pct,
      target_age: goal.target_age,
      notes: goal.notes,
      user_id: goal.user_id,
      created_at: goal.created_at,
      updated_at: goal.updated_at
    }));

    res.json({ goals: mappedGoals });
  } catch (error) {
    console.error('Goals fetch error:', dbErrorCode(error));
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.put('/goal/:goalId', [
  body('name').optional().trim().isLength({ min: 1 }),
  body('target_amount').optional().isFloat({ min: 0 }),
  body('target_date').optional().isISO8601(),
  body('term').optional().isIn(['ST', 'LT']),
  body('recommended_allocation').optional().trim(),
  body('funding_source').optional().trim(),
  body('on_track').optional().isBoolean(),
  body('custom_data').optional().isObject(),
  body('category').optional().trim(),
  body('flexibility').optional().trim(),
  body('span_years').optional().isInt({ min: 0 }),
  body('inflation_pct').optional().isFloat({ min: 0 }),
  body('target_age').optional().isInt({ min: 0, max: 120 }),
  body('notes').optional().trim()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: 'Validation failed', details: fieldErrors(errors) });
    }

    const { goalId } = req.params;
    const updates = [];
    const values = [];
    let paramCount = 1;

    // Build dynamic update query with field mapping
    const goalColumns = new Set([
      'name', 'target_amount', 'target_date', 'target_year', 'term',
      'recommended_allocation', 'funding_source', 'on_track', 'custom_data',
      'category', 'flexibility', 'span_years', 'inflation_pct', 'target_age', 'notes'
    ]);
    const usedColumns = new Set();
    Object.entries(req.body).forEach(([key, value]) => {
      if (value === undefined) return;
      let dbColumn = key;
      if (key === 'description') dbColumn = 'name';
      if (key === 'amount') dbColumn = 'target_amount';
      if (key === 'targetYear') dbColumn = 'target_year';
      if (!goalColumns.has(dbColumn) || usedColumns.has(dbColumn)) return;
      // Extras are merged, so a copy of them that is missing a newer link cannot remove it.
      updates.push(dbColumn === 'custom_data' ? `custom_data = ${mergeExtras('custom_data', '$' + paramCount)}` : `${dbColumn} = $${paramCount}`);
      values.push(value);
      usedColumns.add(dbColumn);
      paramCount++;
    });
    
    if (updates.length === 0) {
      return res.status(400).json({ error: 'No fields to update' });
    }

    values.push(goalId, req.user.id);
    const query = `UPDATE financial_goal SET ${updates.join(', ')}, updated_at = NOW() WHERE id = $${paramCount} AND user_id = $${paramCount + 1} RETURNING *`;
    const result = await inWorkspace(pool, scopeOf(req), true, async (db) => {
      const before = await lockPlain(db, req, 'financial_goal', goalId, 'Goal');
      if (req.body.custom_data) values[values.indexOf(req.body.custom_data)] = JSON.stringify(await checkLinks(db, req.user.id, 'goals', req.body.custom_data, before));
      await db.query(query, values);
      await afterRowChange(db, scopeOf(req), 'goals', before, await savedRow(db, 'financial_goal', goalId));
      return { rows: [await withVersion(db, 'financial_goal', goalId)] };
    });

    res.json({
      message: 'Goal updated successfully',
      goal: result.rows[0]
    });
  } catch (error) {
    if (error instanceof LoanError) return handleLoanError(error, res);
    console.error('Goal update error:', dbErrorCode(error));
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.delete('/goal/:goalId', (req, res) =>
  deletePlanRow(req, res, 'goals', 'financial_goal', req.params.goalId, 'Goal'));

// Expenses routes (singular)
router.post('/expense', [
  body('description').optional().trim(),
  body('category').optional().custom((value) => {
    if (value === null || value === undefined || value === '') return true;
    return typeof value === 'string' && value.trim().length >= 1;
  }),
  body('subcategory').optional().trim(),
  body('frequency').optional().isIn(EXPENSE_FREQUENCIES),
  body('amount').optional().custom((value) => {
    if (value === null || value === undefined || value === '') return true;
    return !isNaN(parseFloat(value)) && parseFloat(value) >= 0;
  }),
  body('personal_inflation').optional().isFloat({ min: 0, max: 100 }),
  body('tag_for').optional().trim(),
  body('lifestyle_level').optional().trim(),
  body('payment_from').optional().trim(),
  body('source').optional().trim(),
  body('notes').optional().trim(),
  body('expiry').optional().isISO8601(),
  body('start_age').optional().isInt({ min: 0, max: 120 }),
  body('end_age').optional().isInt({ min: 0, max: 120 }),
  body('need_type').optional().trim()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: 'Validation failed', details: fieldErrors(errors) });
    }

    // Map Life Sheet fields to LifeMaps schema
    const description = req.body.description ?? req.body.category ?? 'General';
    const category = req.body.category ?? 'General';
    const subcategory = req.body.subcategory ?? req.body.expense_type ?? null;
    const frequency = req.body.frequency ?? 'Monthly';
    const amount = req.body.amount ?? null;
    const personal_inflation = req.body.personal_inflation != null ? asDecimalRate(req.body.personal_inflation, 0.06) : 0.06;
    const tag_for = req.body.tag_for ?? req.body.need_type ?? null;
    const lifestyle_level = req.body.lifestyle_level ?? null;
    const payment_from = req.body.payment_from ?? null;
    const source = req.body.source ?? null;
    const notes = req.body.notes ?? null;
    const expiry = req.body.expiry ?? null;
    const start_age = req.body.start_age ?? null;
    const end_age = req.body.end_age ?? null;
    const need_type = req.body.need_type ?? req.body.tag_for ?? null;

    // Build dynamic query for expense creation
    const fields = ['user_id'];
    const values = [req.user.id];

    const profileId = await ownedProfileId(pool, req);
    if (profileId) {
      fields.push('profile_id');
      values.push(profileId);
    }

    if (description !== null && description !== undefined) { fields.push('description'); values.push(description); }
    if (category !== null && category !== undefined) { fields.push('category'); values.push(category); }
    if (subcategory !== null && subcategory !== undefined) { fields.push('subcategory'); values.push(subcategory); }
    if (frequency !== null && frequency !== undefined) { fields.push('frequency'); values.push(frequency); }
    if (amount !== null && amount !== undefined) { fields.push('amount'); values.push(amount); }
    if (personal_inflation !== null && personal_inflation !== undefined) { fields.push('personal_inflation'); values.push(personal_inflation); }
    if (tag_for !== null && tag_for !== undefined) { fields.push('tag_for'); values.push(tag_for); }
    if (lifestyle_level !== null && lifestyle_level !== undefined) { fields.push('lifestyle_level'); values.push(lifestyle_level); }
    if (payment_from !== null && payment_from !== undefined) { fields.push('payment_from'); values.push(payment_from); }
    if (source !== null && source !== undefined) { fields.push('source'); values.push(source); }
    if (notes !== null && notes !== undefined) { fields.push('notes'); values.push(notes); }
    if (expiry !== null && expiry !== undefined) { fields.push('expiry'); values.push(expiry); }
    if (start_age !== null && start_age !== undefined) { fields.push('start_age'); values.push(start_age); }
    if (end_age !== null && end_age !== undefined) { fields.push('end_age'); values.push(end_age); }
    if (need_type !== null && need_type !== undefined) { fields.push('need_type'); values.push(need_type); }

    const placeholders = fields.map((_, index) => `$${index + 1}`).join(', ');
    if (req.body.need_type !== undefined && req.body.tag_for !== undefined) refuseWholeForm(req, 'financial_expense');
    const query = `INSERT INTO financial_expense (${fields.join(', ')}) VALUES (${placeholders}) RETURNING *`;
    
    const result = await inWorkspace(pool, scopeOf(req), true, async (db) => ({
      rows: [await withVersion(db, 'financial_expense', (await db.query(query, values)).rows[0].id)],
    }));

    res.status(201).json({
      message: 'Expense created successfully',
      expense: result.rows[0]
    });
  } catch (error) {
    handleLoanError(error, res);
  }
});

router.get('/expense/:userId', async (req, res) => {
  try {
    const { userId } = req.params;
    
    if (!checkUserAccess(req, userId)) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const result = await pool.query(
      `SELECT *, ${versionOf('e')} AS row_version FROM financial_expense e WHERE user_id = $1
       AND (to_jsonb(e)->>'rai_inactive') IS DISTINCT FROM 'true' ORDER BY created_at DESC`,
      [userId]
    );

    res.json({ expenses: result.rows });
  } catch (error) {
    console.error('Expenses fetch error:', dbErrorCode(error));
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.put('/expense/:expenseId', [
  body('description').optional().trim(),
  body('category').optional().trim().isLength({ min: 1 }),
  body('subcategory').optional().trim(),
  body('frequency').optional().isIn(EXPENSE_FREQUENCIES),
  body('amount').optional().isFloat({ min: 0 }),
  body('personal_inflation').optional().isFloat({ min: 0, max: 100 }),
  body('tag_for').optional().trim(),
  body('lifestyle_level').optional().trim(),
  body('payment_from').optional().trim(),
  body('source').optional().trim(),
  body('notes').optional().trim(),
  body('expiry').optional().isISO8601(),
  body('start_age').optional().isInt({ min: 0, max: 120 }),
  body('end_age').optional().isInt({ min: 0, max: 120 }),
  body('need_type').optional().trim()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: 'Validation failed', details: fieldErrors(errors) });
    }

    const { expenseId } = req.params;
    const updates = [];
    const values = [];
    let paramCount = 1;

    // Build dynamic update query - map frontend fields to database columns
    const fieldMap = {
      'description': 'description',
      'category': 'category',
      'subcategory': 'subcategory',
      'frequency': 'frequency',
      'amount': 'amount',
      'personal_inflation': 'personal_inflation',
      'tag_for': 'tag_for',
      'lifestyle_level': 'lifestyle_level',
      'payment_from': 'payment_from',
      'source': 'source',
      'notes': 'notes',
      'expiry': 'expiry',
      'start_age': 'start_age',
      'end_age': 'end_age',
      'need_type': 'need_type'
    };
    
    const usedColumns = new Set();
    Object.entries(req.body).forEach(([key, value]) => {
      if (value !== undefined && Object.hasOwn(fieldMap, key)) {
        const dbColumn = fieldMap[key];
        let nextValue = value;
        if (dbColumn === 'personal_inflation') nextValue = asDecimalRate(value, 0.06);
        if (key === 'tag_for' && req.body.need_type == null && !usedColumns.has('need_type')) {
          updates.push(`need_type = $${paramCount}`);
          values.push(value);
          usedColumns.add('need_type');
          paramCount++;
        }
        if (!usedColumns.has(dbColumn)) {
          updates.push(`${dbColumn} = $${paramCount}`);
          values.push(nextValue);
          usedColumns.add(dbColumn);
          paramCount++;
        }
      }
    });

    if (updates.length === 0) {
      return res.status(400).json({ error: 'No fields to update' });
    }

    values.push(expenseId, req.user.id);
    return writeLegacyPlan(req, res, async db => {
      await lockOwned(db, req, 'financial_expense', expenseId);
      const result = await db.query(
        `UPDATE financial_expense SET ${updates.join(', ')}, updated_at=now()
         WHERE id=$${paramCount} AND user_id=$${paramCount + 1} RETURNING *`, values);
      return { message: 'Expense updated successfully', expense: await withVersion(db, 'financial_expense', result.rows[0].id) };
    });
  } catch (error) {
    console.error('Expense update error:', dbErrorCode(error));
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.delete('/expense/:expenseId', (req, res) => writeLegacyPlan(req, res, async db => {
  const { expenseId } = req.params;
  const expense = await lockOwned(db, req, 'financial_expense', expenseId);
  // Preserve the legacy cascade, but only for an unmanaged loan owned by this client.
  let loan;
  if (expense.loan_id) {
    const { rows } = await db.query('SELECT id FROM financial_loan WHERE id=$1 AND user_id=$2 FOR UPDATE',
      [expense.loan_id, req.user.id]);
    if (rows.length) loan = await lockLegacyRow(db, req.user.id, 'financial_loan', expense.loan_id, { remove: true });
  }
  await archiveRow(req, 'financial_expense', expenseId, db);
  if (loan) await archiveRow(req, 'financial_loan', loan.id, db);
  return { message: 'Expense deleted successfully' };
}));

// Bound optional paid calls by the authenticated actor, even when staff switch clients.
const suggestionLimit = rateLimit({
  windowMs: 60_000,
  limit: 30,
  keyGenerator: req => req.admin ? req.admin.role + '/' + req.admin.id : 'client/' + req.user.id,
  skip: () => process.env.ENABLE_EXTERNAL_CLASSIFICATION !== 'true',
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many expense suggestions. Please try again in a minute.' },
});

router.post('/expense/classify', suggestionLimit, [
  body('description').isString().bail().trim().isLength({ min: 1, max: 255 })
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ error: 'Validation failed', details: fieldErrors(errors) });
  }
  res.json(await classifyExpense(req.body.description));
});

// Loans routes (singular)
router.post('/loan', [
  body('lender').optional().trim().isLength({ min: 1 }),
  body('type').optional().trim().isLength({ min: 1 }),
  body('start_date').optional().isISO8601(),
  body('end_date').optional().isISO8601(),
  body('principal_outstanding').optional().isFloat({ min: 0 }),
  body('rate').optional().isFloat({ min: 0, max: 100 }),
  body('emi').optional().custom((value) => {
    if (value === null || value === undefined || value === '') return true;
    return !isNaN(parseFloat(value)) && parseFloat(value) >= 0;
  }),
  body('emi_day').optional().isInt({ min: 1, max: 31 }),
  body('prepay_allowed').optional().isBoolean(),
  body('notes').optional().trim(),
  body('name').optional().trim(),
  body('frequency').optional().trim()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: 'Validation failed', details: fieldErrors(errors) });
    }

    return writeLegacyPlan(req, res, async db => {
      refuseWholeForm(req, 'financial_loan');
      const data = {
        user_id: req.user.id,
        profile_id: await ownedProfileId(db, req),
        lender: req.body.lender ?? req.body.provider,
        type: req.body.type,
        start_date: req.body.start_date,
        end_date: req.body.end_date,
        principal_outstanding: req.body.principal_outstanding ?? req.body.amount,
        rate: req.body.rate ?? req.body.interestRate,
        emi: req.body.emi,
        emi_day: req.body.emi_day,
        prepay_allowed: req.body.prepay_allowed,
        notes: req.body.notes,
        name: req.body.name ?? req.body.loanName,
        frequency: req.body.frequency ?? 'Monthly',
      };
      const fields = Object.keys(data).filter(key => data[key] != null);
      const placeholders = fields.map((_, i) => '$' + (i + 1));
      const result = await db.query(
        `INSERT INTO financial_loan (${fields.join(', ')}) VALUES (${placeholders.join(', ')}) RETURNING *`,
        fields.map(key => data[key]));
      const loan = result.rows[0];
      await syncLegacyRepayment(db, loan);
      return { message: 'Loan created successfully', loan: await withVersion(db, 'financial_loan', loan.id) };
    });
  } catch (error) {
    console.error('Loan creation error:', dbErrorCode(error));
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/loan/:userId', async (req, res) => {
  try {
    const { userId } = req.params;
    
    if (!checkUserAccess(req, userId)) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const result = await pool.query(
      `SELECT *, ${versionOf('l')} AS row_version FROM financial_loan l WHERE user_id = $1
       AND COALESCE(to_jsonb(l)->>'rai_status','current')='current'
       AND (to_jsonb(l)->>'rai_archived') IS DISTINCT FROM 'true'
       ORDER BY created_at DESC`,
      [userId]
    );

    const schedules = await planSchedules(pool, userId, result.rows);

    // Map database fields to frontend field names
    const mappedLoans = result.rows.filter(l => personalPlan(l.rai_fields)).map(({ rai_fields, ...loan }) => {
      let loanExpiry;
      try {
        if (loan.end_date) {
          // Handle both string and Date object cases
          if (typeof loan.end_date === 'string') {
            loanExpiry = parseInt(loan.end_date.split('-')[0]);
          } else {
            // It's a Date object, get the year directly
            loanExpiry = loan.end_date.getFullYear();
          }
        } else {
          loanExpiry = new Date().getFullYear() + 35;
        }
      } catch (error) {
        console.warn('Invalid loan end date');
        loanExpiry = new Date().getFullYear() + 35;
      }
      
      return {
        ...loan,
        ...planAmounts(loan, rai_fields),
        ...(schedules.has(loan.id) ? { plan_schedule: schedules.get(loan.id) } : {}),
        id: loan.id,
        provider: loan.lender,
        lender: loan.lender,
        name: loan.name,
        loanName: loan.name,
        type: loan.type,
        amount: loan.principal_outstanding,
        principal_outstanding: loan.principal_outstanding,
        interestRate: loan.rate ? parseFloat(loan.rate).toFixed(2) : 0,
        rate: loan.rate,
        emi: loan.emi,
        frequency: loan.frequency || 'Monthly',
        notes: loan.notes,
        loanExpiry: loanExpiry,
        user_id: loan.user_id,
        created_at: loan.created_at,
        updated_at: loan.updated_at
      };
    });

    res.json({ loans: mappedLoans });
  } catch (error) {
    console.error('Loans fetch error:', dbErrorCode(error));
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.put('/loan/:loanId', [
  body('lender').optional().trim().isLength({ min: 1 }),
  body('type').optional().trim().isLength({ min: 1 }),
  body('start_date').optional().isISO8601(),
  body('end_date').optional().isISO8601(),
  body('principal_outstanding').optional().isFloat({ min: 0 }),
  body('rate').optional().isFloat({ min: 0, max: 100 }),
  body('emi').optional().isFloat({ min: 0 }),
  body('emi_day').optional().isInt({ min: 1, max: 31 }),
  body('prepay_allowed').optional().isBoolean(),
  body('notes').optional().trim(),
  body('name').optional().trim(),
  body('frequency').optional().trim()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: 'Validation failed', details: fieldErrors(errors) });
    }

    const { loanId } = req.params;
    const updates = [];
    const values = [];
    let paramCount = 1;

    // Build dynamic update query with field mapping
    const loanColumns = new Set([
      'lender', 'type', 'start_date', 'end_date', 'principal_outstanding',
      'rate', 'emi', 'emi_day', 'prepay_allowed', 'notes', 'name', 'frequency'
    ]);
    const usedColumns = new Set();
    Object.entries(req.body).forEach(([key, raw]) => {
      if (raw === undefined) return;
      let dbColumn = key;
      let value = raw;
      if (key === 'provider') dbColumn = 'lender';
      if (key === 'amount') dbColumn = 'principal_outstanding';
      if (key === 'interestRate') dbColumn = 'rate';
      if (key === 'endAge') dbColumn = 'end_date';
      if (key === 'loanName') dbColumn = 'name';
      if (!loanColumns.has(dbColumn) || usedColumns.has(dbColumn)) return;
      updates.push(`${dbColumn} = $${paramCount}`);
      values.push(value);
      usedColumns.add(dbColumn);
      paramCount++;
    });

    if (updates.length === 0) {
      return res.status(400).json({ error: 'No fields to update' });
    }

    values.push(loanId, req.user.id);
    return writeLegacyPlan(req, res, async db => {
      await lockOwned(db, req, 'financial_loan', loanId);
      const result = await db.query(
        `UPDATE financial_loan SET ${updates.join(', ')}, updated_at=now()
         WHERE id=$${paramCount} AND user_id=$${paramCount + 1} RETURNING *`, values);
      const loan = result.rows[0];
      await syncLegacyRepayment(db, loan);
      return { message: 'Loan updated successfully', loan: await withVersion(db, 'financial_loan', loan.id) };
    });
  } catch (error) {
    console.error('Loan update error:', dbErrorCode(error));
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.delete('/loan/:loanId', (req, res) => writeLegacyPlan(req, res, async db => {
  const { loanId } = req.params;
  await lockOwned(db, req, 'financial_loan', loanId);
  await archiveRow(req, 'financial_loan', loanId, db);
  return { message: 'Loan deleted successfully' };
}));

// Plural aliases for Life Sheet frontend compatibility
router.post('/goals', (req, res, next) => {
  req.url = '/goal';
  router.handle(req, res, next);
});

router.get('/goals/:userId', (req, res, next) => {
  req.url = `/goal/${req.params.userId}`;
  router.handle(req, res, next);
});

router.put('/goals/:goalId', (req, res, next) => {
  req.url = `/goal/${req.params.goalId}`;
  router.handle(req, res, next);
});

router.delete('/goals/:goalId', (req, res, next) => {
  req.url = `/goal/${req.params.goalId}`;
  router.handle(req, res, next);
});

router.post('/expenses', (req, res, next) => {
  req.url = '/expense';
  router.handle(req, res, next);
});

router.get('/expenses/:userId', (req, res, next) => {
  req.url = `/expense/${req.params.userId}`;
  router.handle(req, res, next);
});

router.put('/expenses/:expenseId', (req, res, next) => {
  req.url = `/expense/${req.params.expenseId}`;
  router.handle(req, res, next);
});

router.delete('/expenses/:expenseId', (req, res, next) => {
  req.url = `/expense/${req.params.expenseId}`;
  router.handle(req, res, next);
});

router.post('/loans', (req, res, next) => {
  req.url = '/loan';
  router.handle(req, res, next);
});

router.get('/loans/:userId', (req, res, next) => {
  req.url = `/loan/${req.params.userId}`;
  router.handle(req, res, next);
});

router.put('/loans/:loanId', (req, res, next) => {
  req.url = `/loan/${req.params.loanId}`;
  router.handle(req, res, next);
});

router.delete('/loans/:loanId', (req, res, next) => {
  req.url = `/loan/${req.params.loanId}`;
  router.handle(req, res, next);
});

// ==================== ASSET ROUTES ====================

// Create asset
router.post('/asset', [
  body('name').notEmpty().trim().isLength({ min: 1, max: 255 }),
  body('tag').notEmpty().trim().isLength({ min: 1, max: 100 }),
  body('current_value').optional().isFloat({ min: 0 }),
  body('custom_data').optional().isObject()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: 'Validation failed', details: fieldErrors(errors) });
    }

    const { name, tag, current_value, custom_data } = req.body;

    if (!isAllowedAssetTag(tag)) {
      return res.status(400).json({
        error: 'Validation failed',
        details: [{
          type: 'field',
          msg: 'Invalid tag. Must be one of: ' + DEFAULT_ASSET_TAGS.join(', ') + ' or a saved custom tag',
          path: 'tag',
          location: 'body'
        }]
      });
    }
    refuseWholeForm(req, 'assets');
    const result = await inWorkspace(pool, scopeOf(req), true, async (db) => {
      const customData = await checkLinks(db, req.user.id, 'assets', custom_data);
      const finalProfileId = await ownedProfileId(db, req) ?? (await defaultProfile(db, req.user.id)).id;
      await ensureAssetTag(db, req.user.id, tag);
      const { rows } = await insertAssetRow(db, {
        userId: req.user.id,
        profileId: finalProfileId,
        name,
        tag,
        currentValue: current_value,
        customData,
        extras: {
          category: req.body.category,
          sip_amount: req.body.sip_amount,
          sip_frequency: req.body.sip_frequency,
          sip_expiry_date: req.body.sip_expiry_date,
          expected_return: asDecimalRate(req.body.expected_return, null),
          maturity_date: req.body.maturity_date,
          maturity_value: req.body.maturity_value,
          income_amount: req.body.income_amount,
          income_start_date: req.body.income_start_date,
          income_end_date: req.body.income_end_date,
          notes: req.body.notes,
          start_date: req.body.start_date,
        },
      });
      await afterRowChange(db, scopeOf(req), 'assets', null, await savedRow(db, 'assets', rows[0].id));
      return { rows: [await withVersion(db, 'assets', rows[0].id)] };
    });

    res.status(201).json({
      message: 'Asset created successfully',
      asset: result.rows[0]
    });
  } catch (error) {
    handleLoanError(error, res);
  }
});

// Get all assets for user
router.get('/asset/:userId', async (req, res) => {
  try {
    const { userId } = req.params;
    
    if (!checkUserAccess(req, userId)) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const result = await pool.query(
      `SELECT *, ${versionOf('r')} AS row_version FROM assets r WHERE user_id = $1 ORDER BY created_at DESC`,
      [userId]
    );

    res.json({ assets: result.rows });
  } catch (error) {
    console.error('Assets fetch error:', dbErrorCode(error));
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Update asset
router.put('/asset/:assetId', [
  body('name').optional().trim().isLength({ min: 1, max: 255 }),
  body('tag').optional().trim().isLength({ min: 1, max: 100 }),
  body('current_value').optional().isFloat({ min: 0 }),
  body('custom_data').optional().isObject()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: 'Validation failed', details: fieldErrors(errors) });
    }

    const { assetId } = req.params;
    const { name, tag, current_value, custom_data } = req.body;

    // Validate tag if provided - default LifeMap tags always allowed
    if (tag) {
      if (!isAllowedAssetTag(tag)) {
        return res.status(400).json({ 
          error: 'Validation failed', 
          details: [{ 
            type: 'field', 
            msg: 'Invalid tag. Must be one of: ' + DEFAULT_ASSET_TAGS.join(', ') + ' or a saved custom tag', 
            path: 'tag', 
            location: 'body' 
          }] 
        });
      }
    }

    // Build dynamic update query
    const updates = [];
    const values = [];
    let paramCount = 1;

    if (name !== undefined) {
      updates.push(`name = $${paramCount}`);
      values.push(name);
      paramCount++;
    }
    if (tag !== undefined) {
      updates.push(`tag = $${paramCount}`);
      values.push(tag);
      paramCount++;
    }
    if (current_value !== undefined) {
      updates.push(`current_value = $${paramCount}`);
      values.push(current_value);
      paramCount++;
    }
    if (custom_data !== undefined) {
      updates.push(`custom_data = ${mergeExtras('custom_data', '$' + paramCount)}`);
      values.push(custom_data);
      paramCount++;
    }
    const extraAssetFields = ['category', 'sip_amount', 'sip_frequency', 'sip_expiry_date', 'expected_return', 'maturity_date', 'maturity_value', 'income_amount', 'income_start_date', 'income_end_date', 'notes', 'start_date'];
    const numericAssetFields = new Set(['sip_amount', 'expected_return', 'maturity_value', 'income_amount']);
    extraAssetFields.forEach((key) => {
      if (req.body[key] !== undefined) {
        updates.push(`${key} = $${paramCount}`);
        values.push(key === 'expected_return' ? asDecimalRate(req.body[key], null) : numericAssetFields.has(key) ? numOrNull(req.body[key]) : req.body[key]);
        paramCount++;
      }
    });

    if (updates.length === 0) {
      return res.status(400).json({ error: 'No fields to update' });
    }

    updates.push(`updated_at = NOW()`);
    values.push(assetId, req.user.id);

    const query = `UPDATE assets SET ${updates.join(', ')} WHERE id = $${paramCount} AND user_id = $${paramCount + 1} RETURNING *`;
    
    const result = await inWorkspace(pool, scopeOf(req), true, async (db) => {
      const before = await lockPlain(db, req, 'assets', assetId, 'Asset');
      if (custom_data) values[values.indexOf(custom_data)] = JSON.stringify(await checkLinks(db, req.user.id, 'assets', custom_data, before));
      if (tag) await ensureAssetTag(db, req.user.id, tag);
      await db.query(query, values);
      await afterRowChange(db, scopeOf(req), 'assets', before, await savedRow(db, 'assets', assetId));
      return { rows: [await withVersion(db, 'assets', assetId)] };
    });

    res.json({
      message: 'Asset updated successfully',
      asset: result.rows[0]
    });
  } catch (error) {
    if (error instanceof LoanError) return handleLoanError(error, res);
    console.error('Asset update error:', dbErrorCode(error));
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Delete asset
router.delete('/asset/:assetId', (req, res) =>
  deletePlanRow(req, res, 'assets', 'assets', req.params.assetId, 'Asset'));

// ==================== ONE SAVE FROM THE APP ====================
// Added, edited and removed rows and changed profile fields, applied together or not at all. See lib/planChanges.js.
router.post('/plan-changes', async (req, res) => {
  try {
    const scope = scopeOf(req);
    res.json(await inWorkspace(pool, scope, true, db => savePlanChanges(db, scope, req.body || {})));
  } catch (error) {
    // Class 22: a value the column cannot hold.
    if (/^22/.test(error.code || '')) return res.status(400).json({ error: 'One of the values cannot be saved. Check the amounts and dates.' });
    handleLoanError(error, res);
  }
});
router.post('/plan-changes/settle', async (req, res) => {
  try {
    const scope = scopeOf(req);
    res.json(await inWorkspace(pool, scope, true, db => settlePlanChange(db, scope, req.body || {})));
  } catch (error) {
    handleLoanError(error, res);
  }
});

// ==================== SAVED ASSET TOTAL ====================
// The client, their assigned advisor or a super admin may check the saved total against the listed assets.
// inWorkspace() rechecks the assignment and locks the client before anything is written.
router.get('/asset-totals', async (req, res) => {
  try {
    res.json(await inWorkspace(pool, scopeOf(req), false, db => reviewTotals(db, req.user.id)));
  } catch (error) {
    handleLoanError(error, res);
  }
});

const totalsAction = (work) => async (req, res) => {
  try {
    const scope = scopeOf(req);
    const body = req.body || {};
    res.json(await inWorkspace(pool, scope, true, db => work(db, scope, {
      basis: body.basis, financial: body.unlisted_financial, personal: body.unlisted_personal,
    })));
  } catch (error) {
    handleLoanError(error, res);
  }
};
router.post('/asset-totals/confirm', totalsAction(confirmTotals));
router.post('/asset-totals/correct', totalsAction(correctTotals));

// ==================== USER TAGS ROUTES ====================

// Get user's custom tags
router.get('/user-tags/:userId', async (req, res) => {
  try {
    const { userId } = req.params;
    
    if (!checkUserAccess(req, userId)) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const result = await pool.query(
      'SELECT * FROM user_tags WHERE user_id = $1 ORDER BY tag_order, created_at',
      [userId]
    );

    // If no tags exist, create default tags for the user
    if (result.rows.length === 0) {
      
      // Under the client's lock, so two screens asking at once cannot both add them.
      await inWorkspace(pool, scopeOf(req), true, db => ensureAssetTag(db, req.user.id, DEFAULT_ASSET_TAGS[0]));
      
      // Fetch the newly created tags
      const newResult = await pool.query(
        'SELECT * FROM user_tags WHERE user_id = $1 ORDER BY tag_order, created_at',
        [userId]
      );
      
      res.json({ tags: newResult.rows });
    } else {
      res.json({ tags: result.rows });
    }
  } catch (error) {
    console.error('User tags fetch error:', dbErrorCode(error));
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Add new tag for user
router.post('/user-tag', [
  body('tag_name').notEmpty().trim().isLength({ min: 1, max: 100 }),
  body('tag_order').optional().isInt({ min: 0 })
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: 'Validation failed', details: fieldErrors(errors) });
    }

    const { tag_name, tag_order = 0 } = req.body;
    const userId = req.user.id;

    const result = await inWorkspace(pool, scopeOf(req), true, async (db) => {
      const existing = await db.query('SELECT id FROM user_tags WHERE user_id = $1 AND tag_name = $2', [userId, tag_name]);
      requireLoan(!existing.rows.length, 'Tag already exists');
      return db.query(
        'INSERT INTO user_tags (user_id, tag_name, tag_order) VALUES ($1, $2, $3) RETURNING *',
        [userId, tag_name, tag_order]);
    });

    res.json({ tag: result.rows[0] });
  } catch (error) {
    if (error instanceof LoanError) return handleLoanError(error, res);
    console.error('User tag creation error:', dbErrorCode(error));
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Delete tag for user
router.delete('/user-tag/:tagId', async (req, res) => {
  try {
    const { tagId } = req.params;
    const userId = req.user.id;

    // Check ownership
    const tagCheck = await pool.query(
      'SELECT id FROM user_tags WHERE id = $1 AND user_id = $2',
      [tagId, userId]
    );

    if (tagCheck.rows.length === 0) {
      return res.status(404).json({ error: 'Tag not found' });
    }

    // Check if this is the last tag (prevent deleting all tags)
    const tagCount = await pool.query(
      'SELECT COUNT(*) FROM user_tags WHERE user_id = $1',
      [userId]
    );

    if (tagCount.rows[0].count <= 1) {
      return res.status(400).json({ error: 'Cannot delete the last tag' });
    }

    await pool.query(
      'DELETE FROM user_tags WHERE id = $1 AND user_id = $2 RETURNING id',
      [tagId, userId]
    );

    res.json({ message: 'Tag deleted successfully' });
  } catch (error) {
    console.error('User tag deletion error:', dbErrorCode(error));
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ==================== ASSET COLUMN ROUTES ====================

// Get user's custom columns
router.get('/asset-columns/:userId', async (req, res) => {
  try {
    const { userId } = req.params;
    
    if (!checkUserAccess(req, userId)) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const result = await pool.query(
      'SELECT * FROM user_asset_columns WHERE user_id = $1 ORDER BY column_order, created_at',
      [userId]
    );

    // If no columns exist, create default columns for the user
    if (result.rows.length === 0) {
      
      const defaultColumns = CORE_COLUMN_DEFINITIONS;
      
      // Insert default columns
      for (const column of defaultColumns) {
        await pool.query(
          'INSERT INTO user_asset_columns (user_id, column_key, column_label, column_type, column_order) VALUES ($1, $2, $3, $4, $5)',
          [userId, column.key, column.label, column.type, column.order]
        );
      }
      
      // Fetch the newly created columns
      const newResult = await pool.query(
        'SELECT * FROM user_asset_columns WHERE user_id = $1 ORDER BY column_order, created_at',
        [userId]
      );
      
      res.json({ columns: newResult.rows });
    } else {
      res.json({ columns: result.rows });
    }
  } catch (error) {
    console.error('Asset columns fetch error:', dbErrorCode(error));
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Create custom column
router.post('/asset-column', [
  body('column_key').isString().trim().isLength({ min: 1, max: 100 })
    .custom(key => !['__proto__', 'constructor', 'prototype'].includes(key)),
  body('column_label').notEmpty().trim().isLength({ min: 1, max: 255 }),
  body('column_type').optional().isIn(['text', 'number', 'currency', 'date', 'email', 'url']),
  body('column_order').optional().isInt({ min: 0 })
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: 'Validation failed', details: fieldErrors(errors) });
    }

    const { column_key, column_label, column_type = 'text', column_order = 0 } = req.body;

    const result = await pool.query(
      'INSERT INTO user_asset_columns (user_id, column_key, column_label, column_type, column_order) VALUES ($1, $2, $3, $4, $5) RETURNING *',
      [req.user.id, column_key, column_label, column_type, column_order]
    );

    res.status(201).json({
      message: 'Column created successfully',
      column: result.rows[0]
    });
  } catch (error) {
    console.error('Asset column creation error:', dbErrorCode(error));
    if (error.code === '23505') { // Unique constraint violation
      res.status(400).json({ error: 'Column with this key already exists' });
    } else {
      res.status(500).json({ error: 'Internal server error' });
    }
  }
});

// Update custom column
router.put('/asset-column/:columnId', [
  body('column_order').optional().isInt({ min: 0 }),
  body('column_label').optional().trim().isLength({ min: 1, max: 255 }),
  body('column_type').optional().isIn(['text', 'number', 'currency', 'date', 'email', 'url'])
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: 'Validation failed', details: fieldErrors(errors) });
    }

    const { columnId } = req.params;
    const { column_order, column_label, column_type } = req.body;

    // Build update query dynamically
    const updateFields = [];
    const updateValues = [];
    let paramCount = 1;

    if (column_order !== undefined) {
      updateFields.push(`column_order = $${paramCount}`);
      updateValues.push(column_order);
      paramCount++;
    }

    if (column_label !== undefined) {
      updateFields.push(`column_label = $${paramCount}`);
      updateValues.push(column_label);
      paramCount++;
    }

    if (column_type !== undefined) {
      updateFields.push(`column_type = $${paramCount}`);
      updateValues.push(column_type);
      paramCount++;
    }

    if (updateFields.length === 0) {
      return res.status(400).json({ error: 'No fields to update' });
    }

    updateValues.push(columnId, req.user.id);
    const query = `UPDATE user_asset_columns SET ${updateFields.join(', ')} WHERE id = $${paramCount} AND user_id = $${paramCount + 1} RETURNING *`;

    const result = await pool.query(query, updateValues);
    if (!result.rows.length) return res.status(404).json({ error: 'Column not found' });

    res.json({
      message: 'Column updated successfully',
      column: result.rows[0]
    });
  } catch (error) {
    console.error('Asset column update error:', dbErrorCode(error));
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Delete custom column
router.delete('/asset-column/:columnId', async (req, res) => {
  try {
    const { columnId } = req.params;
    const result = await pool.query(
      'DELETE FROM user_asset_columns WHERE id = $1 AND user_id = $2 RETURNING id', [columnId, req.user.id]);
    if (!result.rows.length) return res.status(404).json({ error: 'Column not found' });

    res.json({ message: 'Column deleted successfully' });
  } catch (error) {
    console.error('Asset column deletion error:', dbErrorCode(error));
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Plural aliases for frontend compatibility
router.post('/assets', (req, res, next) => {
  req.url = '/asset';
  router.handle(req, res, next);
});

router.get('/assets/:userId', (req, res, next) => {
  req.url = `/asset/${req.params.userId}`;
  router.handle(req, res, next);
});

router.put('/assets/:assetId', (req, res, next) => {
  req.url = `/asset/${req.params.assetId}`;
  router.handle(req, res, next);
});

router.delete('/assets/:assetId', (req, res, next) => {
  req.url = `/asset/${req.params.assetId}`;
  router.handle(req, res, next);
});

// Column aliases for frontend compatibility
router.post('/asset-columns', (req, res, next) => {
  req.url = '/asset-column';
  router.handle(req, res, next);
});

router.put('/asset-columns/:columnId', (req, res, next) => {
  req.url = `/asset-column/${req.params.columnId}`;
  router.handle(req, res, next);
});

router.delete('/asset-columns/:columnId', (req, res, next) => {
  req.url = `/asset-column/${req.params.columnId}`;
  router.handle(req, res, next);
});

// ==================== WORK ASSETS ROUTES ====================

// Create work asset
router.post('/work-asset', async (req, res) => {
  try {
    const { stream, amount, growthRate, endAge, notes, color } = req.body;
    
    const result = await inWorkspace(pool, scopeOf(req), true, async (db) => {
      refuseWholeForm(req, 'work_assets');
      const profileId = await ownedProfileId(db, req) ?? (await defaultProfile(db, req.user.id)).id;
      const { rows } = await insertWorkAssetRow(db, { userId: req.user.id, profileId, stream, amount, growthRate, endAge, notes, color });
      return { rows: [await withVersion(db, 'work_assets', rows[0].id)] };
    });

    // Map database fields to frontend field names
    const mappedAsset = {
      id: result.rows[0].id,
      stream: result.rows[0].stream,
      amount: result.rows[0].amount,
      growthRate: result.rows[0].growth_rate,
      endAge: result.rows[0].end_age,
      notes: result.rows[0].notes,
      color: result.rows[0].color,
      user_id: result.rows[0].user_id,
      profile_id: result.rows[0].profile_id,
      created_at: result.rows[0].created_at,
      updated_at: result.rows[0].updated_at,
      row_version: result.rows[0].row_version
    };
    
    res.status(201).json(mappedAsset);
  } catch (error) {
    if (error instanceof LoanError) return handleLoanError(error, res);
    console.error('Work asset creation error:', dbErrorCode(error));
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Get work assets for user
router.get('/work-assets/:userId', async (req, res) => {
  try {
    const { userId } = req.params;
    
    if (!checkUserAccess(req, userId)) {
      return res.status(403).json({ error: 'Access denied' });
    }
    
    const result = await pool.query(
      `SELECT *, ${versionOf('r')} AS row_version FROM work_assets r WHERE user_id = $1 ORDER BY created_at DESC`,
      [userId]
    );
    
    // Map database fields to frontend field names
    const mappedAssets = result.rows.map(asset => ({
      id: asset.id,
      stream: asset.stream,
      amount: asset.amount,
      growthRate: asset.growth_rate,
      endAge: asset.end_age,
      notes: asset.notes,
      color: asset.color,
      user_id: asset.user_id,
      profile_id: asset.profile_id,
      created_at: asset.created_at,
      updated_at: asset.updated_at,
      row_version: asset.row_version
    }));
    
    res.json(mappedAssets);
  } catch (error) {
    console.error('Work assets fetch error:', dbErrorCode(error));
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Update work asset
router.put('/work-asset/:assetId', async (req, res) => {
  try {
    const { assetId } = req.params;
    const { stream, amount, growthRate, endAge, notes, color } = req.body;
    
    const updates = [];
    const values = [];
    let paramCount = 1;
    
    if (stream !== undefined) {
      updates.push(`stream = $${paramCount}`);
      values.push(stream);
      paramCount++;
    }
    if (amount !== undefined) {
      updates.push(`amount = $${paramCount}`);
      values.push(amount);
      paramCount++;
    }
    if (growthRate !== undefined) {
      updates.push(`growth_rate = $${paramCount}`);
      values.push(asDecimalRate(growthRate, 0.05));
      paramCount++;
    }
    if (endAge !== undefined) {
      updates.push(`end_age = $${paramCount}`);
      values.push(endAge);
      paramCount++;
    }
    if (notes !== undefined) {
      updates.push(`notes = $${paramCount}`);
      values.push(notes);
      paramCount++;
    }
    if (color !== undefined) {
      updates.push(`color = $${paramCount}`);
      values.push(color);
      paramCount++;
    }
    
    if (updates.length === 0) {
      return res.status(400).json({ error: 'No fields to update' });
    }
    
    values.push(assetId, req.user.id);
    
    const query = `UPDATE work_assets SET ${updates.join(', ')}, updated_at = NOW() WHERE id = $${paramCount} AND user_id = $${paramCount + 1} RETURNING *`;
    const result = await inWorkspace(pool, scopeOf(req), true, async (db) => {
      await lockPlain(db, req, 'work_assets', assetId, 'Work asset');
      await db.query(query, values);
      return { rows: [await withVersion(db, 'work_assets', assetId)] };
    });
    
    // Map database fields to frontend field names
    const mappedAsset = {
      id: result.rows[0].id,
      stream: result.rows[0].stream,
      amount: result.rows[0].amount,
      growthRate: result.rows[0].growth_rate,
      endAge: result.rows[0].end_age,
      notes: result.rows[0].notes,
      color: result.rows[0].color,
      user_id: result.rows[0].user_id,
      profile_id: result.rows[0].profile_id,
      created_at: result.rows[0].created_at,
      updated_at: result.rows[0].updated_at,
      row_version: result.rows[0].row_version
    };
    
    res.json(mappedAsset);
  } catch (error) {
    if (error instanceof LoanError) return handleLoanError(error, res);
    console.error('Work asset update error:', dbErrorCode(error));
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Delete work asset
router.delete('/work-asset/:assetId', (req, res) =>
  deletePlanRow(req, res, 'work', 'work_assets', req.params.assetId, 'Work asset'));

const plannedLoanFields = (body) => ({
  lender: body.lender ?? body.prov ?? null,
  name: body.name ?? null,
  type: body.type ?? body.cat ?? null,
  principal: body.principal ?? body.bal ?? body.principal_outstanding ?? 0,
  rate: body.rate ?? 0,
  emi: body.emi ?? 0,
  frequency: body.frequency ?? body.freq ?? 'Monthly',
  start_year: body.start_year ?? body.start ?? null,
  notes: body.notes ?? null
});

router.post('/planned-loan', (req, res) => writeLegacyPlan(req, res, async db => {
  refuseWholeForm(req, 'planned_loan');
  const profileId = await ownedProfileId(db, req);
  const row = plannedLoanFields(req.body);
  const result = await db.query(
    `INSERT INTO planned_loan
      (user_id, profile_id, lender, name, type, principal, rate, emi, frequency, start_year, notes)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
    [req.user.id, profileId, row.lender, row.name, row.type, row.principal, row.rate, row.emi, row.frequency, row.start_year, row.notes]
  );
  return { plannedLoan: await withVersion(db, 'planned_loan', result.rows[0].id) };
}));

router.get('/planned-loans/:userId', async (req, res) => {
  try {
    const { userId } = req.params;
    if (!checkUserAccess(req, userId)) {
      return res.status(403).json({ error: 'Access denied' });
    }
    const result = await pool.query(
      `SELECT *, ${versionOf('l')} AS row_version FROM planned_loan l WHERE user_id = $1
       AND COALESCE(to_jsonb(l)->>'rai_status','planned')='planned'
       AND (to_jsonb(l)->>'rai_archived') IS DISTINCT FROM 'true'
       ORDER BY start_year NULLS LAST, created_at DESC`,
      [userId]
    );
    const plannedLoans = result.rows.map(row => {
      const loan = { ...row };
      delete loan.rai_fields;
      return loan;
    });
    res.json({ plannedLoans });
  } catch (error) {
    console.error('Planned loans fetch error:', dbErrorCode(error));
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.put('/planned-loan/:loanId', async (req, res) => {
  try {
    const { loanId } = req.params;
    const allowed = ['lender', 'name', 'type', 'principal', 'rate', 'emi', 'frequency', 'start_year', 'notes', 'prov', 'cat', 'bal', 'freq', 'start'];
    const map = { prov: 'lender', cat: 'type', bal: 'principal', freq: 'frequency', start: 'start_year' };
    const updates = [];
    const values = [];
    let n = 1;
    const used = new Set();
    for (const [key, value] of Object.entries(req.body)) {
      if (!allowed.includes(key) || value === undefined) continue;
      const col = map[key] || key;
      if (used.has(col)) continue;
      updates.push(`${col} = $${n++}`);
      values.push(value);
      used.add(col);
    }
    if (!updates.length) return res.status(400).json({ error: 'No fields to update' });
    values.push(loanId, req.user.id);
    return writeLegacyPlan(req, res, async db => {
      await lockOwned(db, req, 'planned_loan', loanId);
      const result = await db.query(
        `UPDATE planned_loan SET ${updates.join(', ')}, updated_at=now()
         WHERE id=$${n} AND user_id=$${n + 1} RETURNING *`, values);
      return { plannedLoan: await withVersion(db, 'planned_loan', result.rows[0].id) };
    });
  } catch (error) {
    console.error('Planned loan update error:', dbErrorCode(error));
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.delete('/planned-loan/:loanId', (req, res) => writeLegacyPlan(req, res, async db => {
  const { loanId } = req.params;
  await lockOwned(db, req, 'planned_loan', loanId);
  await archiveRow(req, 'planned_loan', loanId, db);
  return { message: 'Planned loan deleted successfully' };
}));

router.post('/planned-loans', (req, res, next) => {
  req.url = '/planned-loan';
  router.handle(req, res, next);
});
router.put('/planned-loans/:loanId', (req, res, next) => {
  req.url = `/planned-loan/${req.params.loanId}`;
  router.handle(req, res, next);
});
router.delete('/planned-loans/:loanId', (req, res, next) => {
  req.url = `/planned-loan/${req.params.loanId}`;
  router.handle(req, res, next);
});

// Insurance routes (singular)
router.post('/insurance', [
  body('policy_type').optional({ checkFalsy: true }).trim(),
  body('cover').optional({ checkFalsy: true }).isFloat({ min: 0 }),
  body('premium').optional({ checkFalsy: true }).isFloat({ min: 0 }),
  body('frequency').optional({ checkFalsy: true }).isIn(INSURANCE_FREQUENCIES),
  body('provider').optional({ checkFalsy: true }).trim(),
  body('policy_number').optional({ checkFalsy: true }).trim(),
  body('start_date').optional({ checkFalsy: true }).isISO8601(),
  body('end_date').optional({ checkFalsy: true }).isISO8601(),
  body('notes').optional({ checkFalsy: true }).trim()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: 'Validation failed', details: fieldErrors(errors) });
    }
    const policy_type = String(req.body.policy_type || '').trim() || 'Term life';
    const cover = req.body.cover != null && req.body.cover !== '' ? parseFloat(req.body.cover) : 0;
    const premium = req.body.premium != null && req.body.premium !== '' ? parseFloat(req.body.premium) : 0;
    const frequency = normalizeInsuranceFrequency(req.body.frequency);
    const provider = req.body.provider || null;
    const policy_number = req.body.policy_number || null;
    const start_date = isoDateOrNull(req.body.start_date);
    const end_date = isoDateOrNull(req.body.end_date);
    const notes = req.body.notes || null;

    const result = await inWorkspace(pool, scopeOf(req), true, async (db) => {
      refuseWholeForm(req, 'financial_insurance');
      const profileId = await ownedProfileId(db, req) ?? (await defaultProfile(db, req.user.id)).id;
      const { rows } = await db.query(
        'INSERT INTO financial_insurance (user_id, profile_id, policy_type, cover, premium, frequency, provider, policy_number, start_date, end_date, notes) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *',
        [req.user.id, profileId, policy_type, Number.isFinite(cover) ? cover : 0, Number.isFinite(premium) ? premium : 0, frequency, provider, policy_number, start_date, end_date, notes]
      );
      await syncPremium(db, rows[0]);
      return { rows: [await withVersion(db, 'financial_insurance', rows[0].id)] };
    });

    res.status(201).json({ insurance: result.rows[0] });
  } catch (error) {
    if (error instanceof LoanError) return handleLoanError(error, res);
    console.error('Insurance creation error:', dbErrorCode(error));
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/insurance/:userId', async (req, res) => {
  try {
    const { userId } = req.params;
    
    if (!checkUserAccess(req, userId)) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const result = await pool.query(
      `SELECT *, ${versionOf('r')} AS row_version FROM financial_insurance r WHERE user_id = $1 ORDER BY created_at DESC`,
      [userId]
    );

    res.json({ insurance: result.rows });
  } catch (error) {
    console.error('Insurance fetch error:', dbErrorCode(error));
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.put('/insurance/:insuranceId', [
  body('policy_type').optional({ checkFalsy: true }).trim(),
  body('cover').optional({ checkFalsy: true }).isFloat({ min: 0 }),
  body('premium').optional({ checkFalsy: true }).isFloat({ min: 0 }),
  body('frequency').optional({ checkFalsy: true }).isIn(INSURANCE_FREQUENCIES),
  body('provider').optional({ checkFalsy: true }).trim(),
  body('policy_number').optional({ checkFalsy: true }).trim(),
  body('start_date').optional({ checkFalsy: true }).isISO8601(),
  body('end_date').optional({ checkFalsy: true }).isISO8601(),
  body('notes').optional({ checkFalsy: true }).trim()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: 'Validation failed', details: fieldErrors(errors) });
    }
    const { insuranceId } = req.params;

    const next = { ...req.body };
    if (next.frequency != null && next.frequency !== '') next.frequency = normalizeInsuranceFrequency(next.frequency);
    if ('start_date' in next) next.start_date = isoDateOrNull(next.start_date);
    if ('end_date' in next) next.end_date = isoDateOrNull(next.end_date);
    if (next.policy_type === '') next.policy_type = 'Term life';

    const updates = [];
    const values = [];
    let paramCount = 1;

    INSURANCE_COLUMNS.forEach((key) => {
      if (next[key] !== undefined) {
        updates.push(`${key} = $${paramCount}`);
        values.push(next[key]);
        paramCount++;
      }
    });

    if (updates.length === 0) {
      return res.status(400).json({ error: 'No fields to update' });
    }

    const query = `UPDATE financial_insurance SET ${updates.join(', ')} WHERE id = $${paramCount} AND user_id = $${paramCount + 1} RETURNING *`;
    values.push(insuranceId, req.user.id);

    const updatedInsurance = await inWorkspace(pool, scopeOf(req), true, async (db) => {
      await lockPlain(db, req, 'financial_insurance', insuranceId, 'Insurance');
      const { rows } = await db.query(query, values);
      await syncPremium(db, rows[0]);
      return withVersion(db, 'financial_insurance', insuranceId);
    });

    res.json({ insurance: updatedInsurance });
  } catch (error) {
    if (error instanceof LoanError) return handleLoanError(error, res);
    console.error('Insurance update error:', dbErrorCode(error));
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.delete('/insurance/:insuranceId', (req, res) =>
  deletePlanRow(req, res, 'insurance', 'financial_insurance', req.params.insuranceId, 'Insurance'));

// Insurance routes (plural - for compatibility)
router.post('/insurances', (req, res, next) => {
  req.url = '/insurance';
  router.handle(req, res, next);
});

router.get('/insurances/:userId', (req, res, next) => {
  req.url = `/insurance/${req.params.userId}`;
  router.handle(req, res, next);
});

router.put('/insurances/:insuranceId', (req, res, next) => {
  req.url = `/insurance/${req.params.insuranceId}`;
  router.handle(req, res, next);
});

router.delete('/insurances/:insuranceId', (req, res, next) => {
  req.url = `/insurance/${req.params.insuranceId}`;
  router.handle(req, res, next);
});

// ==================== EXPENSE CATEGORIES ROUTES ====================

// Get all expense categories (global + user-specific)
router.get('/expense-categories/:userId', async (req, res) => {
  try {
    const { userId } = req.params;
    
    if (!checkUserAccess(req, userId)) {
      return res.status(403).json({ error: 'Access denied' });
    }

    // Get global categories (user_id = 0) and user-specific categories
    const result = await pool.query(
      `SELECT id, user_id, category, subcategory, display_order, created_at
       FROM expense_categories 
       WHERE user_id = 0 OR user_id = $1
       ORDER BY user_id DESC, display_order, category, subcategory`,
      [userId]
    );

    res.json({ categories: result.rows });
  } catch (error) {
    console.error('Expense categories fetch error:', dbErrorCode(error));
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Add new user-specific expense category
router.post('/expense-category', [
  body('category').notEmpty().trim().isLength({ min: 1, max: 255 }),
  body('subcategory').notEmpty().trim().isLength({ min: 1, max: 255 }),
  body('display_order').optional().isInt({ min: 0 })
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: 'Validation failed', details: fieldErrors(errors) });
    }

    const { category, subcategory, display_order = 0 } = req.body;
    const userId = req.user.id;

    // Check if this category/subcategory combination already exists for this user
    const existing = await pool.query(
      'SELECT id FROM expense_categories WHERE user_id = $1 AND category = $2 AND subcategory = $3',
      [userId, category, subcategory]
    );

    if (existing.rows.length > 0) {
      return res.status(400).json({ error: 'This category/subcategory combination already exists' });
    }

    const result = await pool.query(
      'INSERT INTO expense_categories (user_id, category, subcategory, display_order) VALUES ($1, $2, $3, $4) RETURNING *',
      [userId, category, subcategory, display_order]
    );

    res.status(201).json({ category: result.rows[0] });
  } catch (error) {
    console.error('Expense category creation error:', dbErrorCode(error));
    if (error.code === '23505') { // Unique constraint violation
      res.status(400).json({ error: 'This category/subcategory combination already exists' });
    } else {
      res.status(500).json({ error: 'Internal server error' });
    }
  }
});

// Delete user-specific expense category
router.delete('/expense-category/:categoryId', async (req, res) => {
  try {
    const { categoryId } = req.params;
    const result = await pool.query(
      'DELETE FROM expense_categories WHERE id = $1 AND user_id = $2 RETURNING id', [categoryId, req.user.id]);
    if (!result.rows.length) return res.status(404).json({ error: 'Category not found' });

    res.json({ message: 'Category deleted successfully' });
  } catch (error) {
    console.error('Expense category deletion error:', dbErrorCode(error));
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ==================== EXPENSE TAGS ROUTES ====================

// Get all expense tags for a user (grouped by tag_label)
router.get('/expense-tags/:userId', async (req, res) => {
  try {
    const { userId } = req.params;
    
    if (!checkUserAccess(req, userId)) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const result = await pool.query(
      `SELECT id, user_id, tag_label, tag_name, display_order, created_at, updated_at
       FROM expense_tags 
       WHERE user_id = $1
       ORDER BY tag_label, display_order, tag_name`,
      [userId]
    );

    // Group by tag_label
    const groupedTags = {
      'For': [],
      'Lifestyle Level': [],
      'Payment From': []
    };

    result.rows.forEach(tag => {
      if (Object.hasOwn(groupedTags, tag.tag_label)) {
        groupedTags[tag.tag_label].push(tag);
      }
    });

    res.json({ tags: groupedTags });
  } catch (error) {
    console.error('Expense tags fetch error:', dbErrorCode(error));
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Create new expense tag
router.post('/expense-tag', [
  body('tag_label').isIn(['For', 'Lifestyle Level', 'Payment From']),
  body('tag_name').notEmpty().trim().isLength({ min: 1, max: 255 }),
  body('display_order').optional().isInt({ min: 0 })
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: 'Validation failed', details: fieldErrors(errors) });
    }

    const { tag_label, tag_name, display_order = 0 } = req.body;
    const userId = req.user.id;

    // Check if this tag already exists for this user
    const existing = await pool.query(
      'SELECT id FROM expense_tags WHERE user_id = $1 AND tag_label = $2 AND tag_name = $3',
      [userId, tag_label, tag_name.trim()]
    );

    if (existing.rows.length > 0) {
      return res.status(400).json({ error: 'This tag already exists' });
    }

    const result = await pool.query(
      'INSERT INTO expense_tags (user_id, tag_label, tag_name, display_order) VALUES ($1, $2, $3, $4) RETURNING *',
      [userId, tag_label, tag_name.trim(), display_order]
    );

    res.status(201).json({ tag: result.rows[0] });
  } catch (error) {
    console.error('Expense tag creation error:', dbErrorCode(error));
    if (error.code === '23505') { // Unique constraint violation
      res.status(400).json({ error: 'This tag already exists' });
    } else {
      res.status(500).json({ error: 'Internal server error' });
    }
  }
});

// Delete expense tag
router.delete('/expense-tag/:tagId', async (req, res) => {
  try {
    const { tagId } = req.params;
    const result = await pool.query(
      'DELETE FROM expense_tags WHERE id = $1 AND user_id = $2 RETURNING id', [tagId, req.user.id]);
    if (!result.rows.length) return res.status(404).json({ error: 'Tag not found' });

    res.json({ message: 'Tag deleted successfully' });
  } catch (error) {
    console.error('Expense tag deletion error:', dbErrorCode(error));
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
