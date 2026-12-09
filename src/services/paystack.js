import { AppError } from '../utils/respond.js';

// Minimal Paystack client (no SDK). Needs PAYSTACK_SECRET_KEY (sk_test_... while testing).
const BASE = 'https://api.paystack.co';

function secret() {
  const key = process.env.PAYSTACK_SECRET_KEY;
  if (!key) throw new AppError(503, 'PAYMENTS_NOT_ENABLED', 'Online payment is not set up yet');
  return key;
}

async function call(path, options = {}) {
  let res;
  try {
    res = await fetch(`${BASE}${path}`, {
      ...options,
      headers: { Authorization: `Bearer ${secret()}`, 'Content-Type': 'application/json', ...(options.headers || {}) },
    });
  } catch {
    throw new AppError(502, 'PAYMENT_PROVIDER_UNREACHABLE', 'Could not reach the payment provider. Try again.');
  }
  const json = await res.json().catch(() => null);
  if (!res.ok || !json || json.status !== true) {
    throw new AppError(502, 'PAYMENT_PROVIDER_ERROR', (json && json.message) || 'The payment provider refused the request');
  }
  return json.data;
}

// amountNaira is a whole number of naira; Paystack wants kobo.
export const initializeTransaction = ({ email, amountNaira, reference, callbackUrl, metadata }) =>
  call('/transaction/initialize', {
    method: 'POST',
    body: JSON.stringify({ email, amount: amountNaira * 100, currency: 'NGN', reference, callback_url: callbackUrl, metadata }),
  });

export const verifyTransaction = (reference) => call(`/transaction/verify/${encodeURIComponent(reference)}`);
