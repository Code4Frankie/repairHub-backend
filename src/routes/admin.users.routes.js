import express from 'express';
import { z } from 'zod';
import bcrypt from 'bcryptjs';
import { pool } from '../db.js';
import { AppError, ok, asyncHandler } from '../utils/respond.js';
import validate from '../middleware/validate.js';
import { authenticate, requireRole } from '../middleware/auth.js';

// Admin user management.
//   GET  /admin/users?role=&q=&page=&limit=   every user, newest first
//   POST /admin/users                         create another admin
const router = express.Router();
const admin = [authenticate, requireRole('ADMIN')];

const createSchema = z.object({
  fullName: z.string().trim().min(2).max(100),
  email: z.string().trim().toLowerCase().email().max(255),
  phone: z.string().trim().regex(/^\+[1-9]\d{7,14}$/, 'must be in international format, e.g. +2348012345678'),
  password: z.string().min(8).max(100),
});

const view = (u) => ({
  id: u.id,
  fullName: u.full_name,
  email: u.email,
  phone: u.phone,
  role: u.role,
  createdAt: u.created_at,
});

router.get(
  '/admin/users',
  ...admin,
  asyncHandler(async (req, res) => {
    const page = Math.max(parseInt(req.query.page) || 1, 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit) || 20, 1), 100);
    const role = ['CUSTOMER', 'TECHNICIAN', 'ADMIN'].includes(req.query.role) ? req.query.role : null;
    const q = req.query.q ? `%${String(req.query.q).trim()}%` : null;

    const where = `($1::text IS NULL OR u.role::text = $1) AND ($2::text IS NULL OR u.full_name ILIKE $2 OR u.email ILIKE $2)`;
    const total = await pool.query(`SELECT count(*)::int AS n FROM users u WHERE ${where}`, [role, q]);
    const { rows } = await pool.query(
      `SELECT u.id, u.full_name, u.email, u.phone, u.role, u.created_at
         FROM users u WHERE ${where}
        ORDER BY u.created_at DESC LIMIT $3 OFFSET $4`,
      [role, q, limit, (page - 1) * limit]
    );

    ok(res, {
      items: rows.map(view),
      meta: { page, limit, total: total.rows[0].n, totalPages: Math.ceil(total.rows[0].n / limit) },
    });
  })
);

router.post(
  '/admin/users',
  ...admin,
  validate(createSchema),
  asyncHandler(async (req, res) => {
    const b = req.body;
    const exists = await pool.query('SELECT 1 FROM users WHERE email = $1', [b.email]);
    if (exists.rowCount) throw new AppError(409, 'ALREADY_EXISTS', 'An account with this email already exists');

    const hash = await bcrypt.hash(b.password, 10);
    // ASSUMPTION: column names. Copy the INSERT from the register route if yours differ.
    const { rows } = await pool.query(
      `INSERT INTO users (full_name, email, phone, password_hash, role)
       VALUES ($1, $2, $3, $4, 'ADMIN')
       RETURNING id, full_name, email, phone, role, created_at`,
      [b.fullName, b.email, b.phone, hash]
    );
    ok(res, { user: view(rows[0]) }, 201);
  })
);

export default router;
