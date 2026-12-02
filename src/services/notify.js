// src/services/notify.js
//
// The one function every module calls to tell a user something happened.
//
//   notify(userId, 'QUOTE_RECEIVED', { requestId, quoteId });
//
// - It writes the in-app notification row (the in-app list is the source of truth).
// - For the seven push events it also hands the row to the push sender, once one is registered.
// - It NEVER throws, so a notification problem can never fail the request that caused it.
// - Call it AFTER your transaction has committed, and you do not need to await it.
//
// Owner: notifications (feature/notifications-and-claims). Callers should not need to change
// when push is added: the owner only calls registerPushSender() from their own push service.
import { pool } from '../db.js';

const PUSH_EVENTS = new Set([
  'NEW_REQUEST',       // technician: a matching request arrived
  'QUOTE_RECEIVED',    // customer: a quote arrived on your request
  'QUOTE_ACCEPTED',    // technician: your quote was accepted
  'CHANGE_REQUESTED',  // customer: your technician asked for a price change
  'CHANGE_DECIDED',    // technician: your change was approved or rejected
  'JOB_SENT_BACK',     // technician: the customer sent the job back
  'CLAIM_RAISED',      // technician: a warranty claim was raised on your job
]);

let pushSender = null;

// The push service calls this once when it loads: registerPushSender(async (row) => { ... })
function registerPushSender(fn) {
  pushSender = fn;
}

async function notify(userId, type, payload = {}) {
  try {
    const push = PUSH_EVENTS.has(type);
    const r = await pool.query(
      `INSERT INTO notifications (user_id, event_type, payload, push_status)
       VALUES ($1, $2, $3, $4)
       RETURNING id, user_id, event_type, payload`,
      [userId, type, JSON.stringify(payload), push ? 'PENDING' : 'NOT_APPLICABLE']
    );
    if (push && pushSender) {
      pushSender(r.rows[0]).catch((err) => console.error('Push failed:', err.message));
    }
  } catch (err) {
    console.error('notify failed:', err.message);
  }
}

export { notify, registerPushSender, PUSH_EVENTS };
