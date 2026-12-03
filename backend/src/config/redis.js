const Redis = require('ioredis');
const logger = require('./logger');

let redis = null;

async function initRedis() {
  redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', {
    retryStrategy: (times) => Math.min(times * 50, 2000),
    maxRetriesPerRequest: 3,
    enableReadyCheck: true,
    lazyConnect: false,
    keepAlive: 30000,              // 30sn keep-alive — bağlantı kopmalarını önle
    connectTimeout: 5000,          // 5sn bağlantı timeout
    commandTimeout: 5000,          // 5sn komut timeout — asılı kalma engeli
  });

  redis.on('error', (err) => logger.error('Redis hatası:', err.message));
  redis.on('connect', () => logger.debug('Redis bağlandı'));
  redis.on('reconnecting', () => logger.warn('Redis yeniden bağlanıyor...'));

  return redis;
}

function getRedis() {
  if (!redis) throw new Error('Redis başlatılmadı');
  return redis;
}

module.exports = { initRedis, getRedis };
