import express from 'express';
import { query } from '../db.js';
import { ok, asyncHandler } from '../utils/respond.js';
import lookupsRoutes from './lookups.routes.js';
import authRoutes from './auth.routes.js';
import techniciansRoutes from './technicians.routes.js';

const router = express.Router();

router.get(
  '/health',
  asyncHandler(async (req, res) => {
    let db = true;
    try {
      await query('SELECT 1');
    } catch (err) {
      db = false;
    }
    ok(res, { status: 'ok', db, time: new Date().toISOString() });
  })
);

router.use(lookupsRoutes);
router.use(authRoutes);
router.use(techniciansRoutes);

export default router;
