import rateLimit from 'express-rate-limit';
import config from '../config.js';

const tooMany = (req, res) =>
  res.status(429).json({
    success: false,
    error: { code: 'TOO_MANY_REQUESTS', message: 'Too many attempts. Please try again later.' },
  });

// Used on login, register and password reset
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: config.authRateLimit,
  standardHeaders: true,
  legacyHeaders: false,
  handler: tooMany,
});

export { authLimiter };
