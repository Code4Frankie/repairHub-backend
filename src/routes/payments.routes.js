import express from 'express';
import { z } from 'zod';
import { pool, withTransaction } from '../db.js';
import { AppError, ok, asyncHandler } from '../utils/respond.js';
import validate from '../middleware/validate.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { notify } from '../services/notify.js';
import { initializeTransaction, verifyTransaction } from '../services/paystack.js';

// Online payment with Paystack.
//   POST /jobs/:id/pay           customer: start a payment for a READY job -> { authorizationUrl, reference }
//   POST /jobs/:id/pay/verify    customer: { reference } after Paystack sends them back; completes the job when paid
//   POST /webhooks/paystack      Paystack calls this on charge.success; the payment is re-checked with Paystack itself
// A paid job is completed exactly as the technician's "complete" does: payment recorded, parts, warranty, commission.
const router = express.Router();
const id = z.string().uuid();
const notFound = () => new AppError(404, 'NOT_FOUND', 'Job not found');
const customer = [authenticate, requireRole('CUSTOMER')];

const verifySchema = z.object({ reference: z.string().trim().min(5).max(100) });

const methodFor = (channel) => (channel === 'card' ? 'CARD' : channel === 'bank_transfer' || channel === 'bank' ? 'TRANSFER' : 'OTHER');

// Completes a READY job after a confirmed payment. Safe to call twice (webhook and verify can race).
async function completePaidJob({ jobId, paystack }) {
  const out = await withTransaction(async (client) => {
    const job = (await client.query('SELECT * FROM jobs WHERE id = $1 FOR UPDATE', [jobId])).rows[0];
    if (!job) throw notFound();
    if (job.status === 'COMPLETED') return { job, already: true };
    if (job.status !== 'READY') throw new AppError(409, 'INVALID_STATE', 'This job is not ready for payment');

    // The amount paid must equal the job total, in kobo, in naira
    if (paystack.currency !== 'NGN' || Number(paystack.amount) !== Number(job.total) * 100) {
      throw new AppError(409, 'AMOUNT_MISMATCH', 'The amount paid does not match the job total');
    }

    const quote = (await client.query('SELECT warranty_days FROM quotes WHERE id = $1', [job.quote_id])).rows[0];

    await client.query(
      `INSERT INTO payments (job_id, kind, amount, method, recorded_by)
       VALUES ($1, 'REPAIR', $2, $3::payment_method, $4)`,
      [job.id, job.total, methodFor(paystack.channel), job.customer_id]
    );
    await client.query(
      `INSERT INTO parts_used (job_id, name, grade, cost)
       SELECT $1::uuid, name, grade, cost FROM quote_lines WHERE quote_id = $2::uuid
       UNION ALL
       SELECT $1::uuid, l.name, l.grade, l.cost
         FROM change_request_lines l JOIN change_requests c ON c.id = l.change_request_id
        WHERE c.job_id = $1::uuid AND c.status = 'APPROVED'`,
      [job.id, job.quote_id]
    );
    const updated = (
      await client.query(
        `UPDATE jobs
            SET status = 'COMPLETED',
                completed_at = now(),
                warranty_days = $2::int,
                warranty_ends_at = now() + make_interval(days => $2::int),
                commission_amount = round(total * commission_rate / 100)::int,
                updated_at = now()
          WHERE id = $1 RETURNING *`,
        [job.id, quote.warranty_days]
      )
    ).rows[0];
    await client.query(
      `INSERT INTO job_events (job_id, actor_id, type, from_status, to_status, note)
       VALUES ($1, $2, 'COMPLETED', 'READY', 'COMPLETED', 'Paid online')`,
      [job.id, job.customer_id]
    );
    return { job: updated, already: false };
  });

  if (!out.already) notify(out.job.technician_id, 'JOB_COMPLETED', { jobId: out.job.id });
  return out;
}

// Checks a reference with Paystack and completes the job it belongs to.
async function settleReference(reference, expectedJobId) {
  const tx = await verifyTransaction(reference);
  if (tx.status !== 'success') return { paid: false, status: tx.status };
  const jobId = tx.metadata && tx.metadata.jobId;
  if (!jobId || !id.safeParse(jobId).success || (expectedJobId && jobId !== expectedJobId)) {
    throw new AppError(409, 'REFERENCE_MISMATCH', 'This payment does not belong to this job');
  }
  await completePaidJob({ jobId, paystack: tx });
  return { paid: true, jobId };
}

// POST /jobs/:id/pay
router.post(
  '/jobs/:id/pay',
  ...customer,
  asyncHandler(async (req, res) => {
    if (!id.safeParse(req.params.id).success) throw notFound();
    const job = (await pool.query('SELECT id, status, total FROM jobs WHERE id = $1 AND customer_id = $2', [req.params.id, req.user.id])).rows[0];
    if (!job) throw notFound();
    if (job.status !== 'READY') throw new AppError(409, 'INVALID_STATE', 'You can pay once the repair is ready');
    if (!(job.total > 0)) throw new AppError(409, 'INVALID_STATE', 'This job has nothing to pay');

    const email = (await pool.query('SELECT email FROM users WHERE id = $1', [req.user.id])).rows[0].email;
    const reference = `rh_${job.id.replace(/-/g, '').slice(0, 12)}_${Date.now()}`;
    const appUrl = (process.env.APP_URL || '').replace(/\/$/, '');

    const tx = await initializeTransaction({
      email,
      amountNaira: job.total,
      reference,
      callbackUrl: `${appUrl}/job/${job.id}`,
      metadata: { jobId: job.id },
    });
    ok(res, { authorizationUrl: tx.authorization_url, reference: tx.reference || reference });
  })
);

// POST /jobs/:id/pay/verify   { reference }
router.post(
  '/jobs/:id/pay/verify',
  ...customer,
  validate(verifySchema),
  asyncHandler(async (req, res) => {
    if (!id.safeParse(req.params.id).success) throw notFound();
    const mine = await pool.query('SELECT 1 FROM jobs WHERE id = $1 AND customer_id = $2', [req.params.id, req.user.id]);
    if (!mine.rowCount) throw notFound();
    const result = await settleReference(req.body.reference, req.params.id);
    ok(res, result);
  })
);

// POST /webhooks/paystack   no sign-in. Nothing in the body is trusted: the reference is re-checked with Paystack.
router.post(
  '/webhooks/paystack',
  asyncHandler(async (req, res) => {
    const event = req.body || {};
    const reference = event.event === 'charge.success' && event.data && event.data.reference;
    if (reference) {
      try {
        await settleReference(reference, null);
      } catch (err) {
        // Always answer 200 so Paystack does not retry forever for a payment we cannot match
        console.error('paystack webhook:', err.message);
      }
    }
    res.status(200).json({ received: true });
  })
);

export default router;
