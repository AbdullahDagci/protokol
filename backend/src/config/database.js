const { PrismaClient } = require('@prisma/client');
const logger = require('./logger');

// Connection pool: DATABASE_URL'e ?connection_limit=N&pool_timeout=N eklenebilir
// Varsayılan: max 20 bağlantı, 10sn pool timeout
const poolSize = parseInt(process.env.DB_POOL_SIZE || '20');
const poolTimeout = parseInt(process.env.DB_POOL_TIMEOUT || '10');

// DATABASE_URL'e pool parametrelerini ekle (yoksa)
let dbUrl = process.env.DATABASE_URL || '';
if (dbUrl && !dbUrl.includes('connection_limit')) {
  const separator = dbUrl.includes('?') ? '&' : '?';
  dbUrl += `${separator}connection_limit=${poolSize}&pool_timeout=${poolTimeout}`;
}

const prisma = new PrismaClient({
  log: process.env.NODE_ENV === 'development'
    ? ['query', 'error', 'warn']
    : [
        'error',
        { level: 'warn', emit: 'event' },
        { level: 'query', emit: 'event' },
      ],
  ...(dbUrl ? { datasources: { db: { url: dbUrl } } } : {}),
});

// Production'da yavaş sorguları logla (>200ms)
if (process.env.NODE_ENV !== 'development') {
  prisma.$on('query', (e) => {
    if (e.duration > 200) {
      logger.warn(`[Slow Query] ${e.duration}ms — ${e.query.substring(0, 200)}`);
    }
  });
}

module.exports = { prisma };
