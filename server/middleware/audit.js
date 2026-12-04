const { AuditLog } = require('../models');
const getClientIp = require('../utils/getClientIp');

const SENSITIVE_KEY_PATTERN =
  /pass(word|wd|phrase)?|secret|token|authorization|cookie|api[-_]?key|private[-_]?key|jwt|credit[-_]?card|ssn|cvv/i;

const MAX_REDACT_DEPTH = 8;

const redactSensitiveData = (value, seen = new WeakSet(), depth = 0) => {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }

  if (value instanceof Date) {
    return value;
  }

  if (depth >= MAX_REDACT_DEPTH) {
    return '[TRUNCATED]';
  }

  if (seen.has(value)) {
    return '[CIRCULAR]';
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveData(item, seen, depth + 1));
  }

  const sanitized = {};
  for (const [key, val] of Object.entries(value)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      sanitized[key] = '[REDACTED]';
    } else {
      sanitized[key] = redactSensitiveData(val, seen, depth + 1);
    }
  }
  return sanitized;
};

const auditLog = (action, entityType) => {
  return async (req, res, next) => {
    const originalSend = res.send;
    
    res.send = function (data) {
      res.send = originalSend;
      
      // Only log successful requests
      if (res.statusCode >= 200 && res.statusCode < 300) {
        const clientIp = getClientIp(req);
        
        // Debug logging for IP detection
        if (process.env.NODE_ENV === 'development') {
          console.log('[Audit] IP Detection:', {
            'x-forwarded-for': req.headers['x-forwarded-for'],
            'x-real-ip': req.headers['x-real-ip'],
            'x-vercel-forwarded-for': req.headers['x-vercel-forwarded-for'],
            'req.ip': req.ip,
            'connection.remoteAddress': req.connection?.remoteAddress,
            'detected': clientIp
          });
        }
        
        const logEntry = {
          user_id: req.user?.user_id || req.user?._id || null,
          username: req.user?.username || 'anonymous',
          action,
          entity_type: entityType,
          entity_id: req.params.id || null,
          details: {
            method: req.method,
            path: req.path,
            body: redactSensitiveData(req.body)
          },
          ip_address: clientIp,
          user_agent: req.get('user-agent')
        };

        AuditLog.create(logEntry)
          .catch(err => console.error('Audit log error:', err));
      }

      return res.send(data);
    };

    next();
  };
};

module.exports = auditLog;
