import express from 'express';
import { z } from 'zod';
import cloudinaryPackage from 'cloudinary';
import { pool } from '../db.js';
import { AppError, ok, asyncHandler } from '../utils/respond.js';
import { authenticate, requireRole } from '../middleware/auth.js';

// Already configured in services/cloudinary.js (the package keeps one shared setup)
const cloudinary = cloudinaryPackage.v2;

const router = express.Router();

router.use('/admin', authenticate, requireRole('ADMIN'));

const decisionSchema = z.object({
  note: z.string().trim().max(500).optional(),
});

const rejectSchema = z.object({
  reason: z.string().trim().min(3).max(500),
});

// Return technicians who have submitted both required documents.
router.get(
  '/admin/verifications',
  asyncHandler(async (req, res) => {
    const status = req.query.status || 'PENDING';
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 10));
    const offset = (page - 1) * limit;

    if (!['PENDING', 'APPROVED', 'REJECTED'].includes(status)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid verification status');
    }

    const result = await pool.query(
      `SELECT
         tp.user_id AS "technicianId",
         u.full_name AS name,
         tp.created_at AS "submittedAt",
         tp.workshop_address AS "workshopAddress",
         ARRAY_AGG(DISTINCT vd.type::text) AS documents,
         COUNT(*) OVER()::int AS total
       FROM technician_profiles tp
       JOIN users u ON u.id = tp.user_id
       JOIN verification_documents vd ON vd.technician_id = tp.user_id
       WHERE tp.verification_status = $1
       GROUP BY tp.user_id, u.full_name, tp.created_at, tp.workshop_address
       HAVING COUNT(DISTINCT vd.type) = 2
       ORDER BY tp.created_at ASC
       LIMIT $2 OFFSET $3`,
      [status, limit, offset]
    );

    const total = result.rows.length ? result.rows[0].total : 0;
    const items = result.rows.map(({ total: _total, ...item }) => item);

    ok(res, {
      items,
      meta: { page, limit, total },
    });
  })
);

// Return one technician and short-lived links to private verification documents.
router.get(
  '/admin/verifications/:technicianId',
  asyncHandler(async (req, res) => {
    const { technicianId } = req.params;

    const technicianResult = await pool.query(
      `SELECT
         u.id,
         u.full_name AS name,
         u.email,
         u.phone,
         tp.workshop_address AS "workshopAddress"
       FROM users u
       JOIN technician_profiles tp ON tp.user_id = u.id
       WHERE u.id = $1 AND u.role = 'TECHNICIAN'`,
      [technicianId]
    );

    if (!technicianResult.rowCount) {
      throw new AppError(404, 'NOT_FOUND', 'Technician not found');
    }

    const categoriesResult = await pool.query(
      `SELECT c.id, c.name
       FROM technician_categories tc
       JOIN categories c ON c.id = tc.category_id
       WHERE tc.technician_id = $1`,
      [technicianId]
    );

    const areasResult = await pool.query(
      `SELECT sa.id, sa.name, sa.city
       FROM technician_service_areas tsa
       JOIN service_areas sa ON sa.id = tsa.service_area_id
       WHERE tsa.technician_id = $1`,
      [technicianId]
    );

    const documentsResult = await pool.query(
      `SELECT type, cloudinary_public_id
       FROM verification_documents
       WHERE technician_id = $1
       ORDER BY created_at DESC`,
      [technicianId]
    );

    const expiresAt = Math.floor(Date.now() / 1000) + 300;

    const documents = documentsResult.rows.map((doc) => ({
      type: doc.type,
      url: cloudinary.utils.private_download_url(
        doc.cloudinary_public_id,
        doc.cloudinary_public_id.toLowerCase().endsWith('.pdf') ? 'pdf' : '',
        {
          type: 'authenticated',
          expires_at: expiresAt,
        }
      ),
      expiresAt: new Date(expiresAt * 1000).toISOString(),
    }));

    ok(res, {
      technician: {
        ...technicianResult.rows[0],
        categories: categoriesResult.rows,
        serviceAreas: areasResult.rows,
      },
      documents,
    });
  })
);

// Approve a technician after both required documents have been submitted.
router.post(
  '/admin/verifications/:technicianId/approve',
  asyncHandler(async (req, res) => {
    const parsed = decisionSchema.safeParse(req.body || {});
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', parsed.error.issues[0].message);
    }

    const { technicianId } = req.params;

    const result = await pool.query(
      `UPDATE technician_profiles tp
       SET verification_status = 'APPROVED',
           reviewed_by = $2,
           reviewed_at = now(),
           rejection_reason = NULL,
           updated_at = now()
       WHERE tp.user_id = $1
         AND tp.verification_status = 'PENDING'
         AND (
           SELECT COUNT(DISTINCT vd.type)
           FROM verification_documents vd
           WHERE vd.technician_id = tp.user_id
         ) = 2
       RETURNING verification_status AS "verificationStatus"`,
      [technicianId, req.user.id]
    );

    if (!result.rowCount) {
      const exists = await pool.query(
        'SELECT verification_status FROM technician_profiles WHERE user_id = $1',
        [technicianId]
      );

      if (!exists.rowCount) {
        throw new AppError(404, 'NOT_FOUND', 'Technician not found');
      }

      throw new AppError(409, 'INVALID_STATE', 'Technician must be pending and have both verification documents');
    }

    ok(res, result.rows[0]);
  })
);

// Reject a technician and provide a reason they can read.
router.post(
  '/admin/verifications/:technicianId/reject',
  asyncHandler(async (req, res) => {
    const parsed = rejectSchema.safeParse(req.body || {});
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', parsed.error.issues[0].message);
    }

    const { technicianId } = req.params;

    const result = await pool.query(
      `UPDATE technician_profiles tp
       SET verification_status = 'REJECTED',
           rejection_reason = $2,
           reviewed_by = $3,
           reviewed_at = now(),
           updated_at = now()
       WHERE tp.user_id = $1
         AND tp.verification_status = 'PENDING'
         AND (
           SELECT COUNT(DISTINCT vd.type)
           FROM verification_documents vd
           WHERE vd.technician_id = tp.user_id
         ) = 2
       RETURNING verification_status AS "verificationStatus"`,
      [technicianId, parsed.data.reason, req.user.id]
    );

    if (!result.rowCount) {
      const exists = await pool.query(
        'SELECT verification_status FROM technician_profiles WHERE user_id = $1',
        [technicianId]
      );

      if (!exists.rowCount) {
        throw new AppError(404, 'NOT_FOUND', 'Technician not found');
      }

      throw new AppError(409, 'INVALID_STATE', 'Technician must be pending and have both verification documents');
    }

    ok(res, result.rows[0]);
  })
);

export default router;