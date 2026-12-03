const crypto = require('crypto');

const ALGORITHM = 'aes-256-gcm';
const KEY = process.env.CAMERA_ENCRYPTION_KEY;

function getKey() {
  if (!KEY) throw new Error('CAMERA_ENCRYPTION_KEY tanımlı değil');
  return Buffer.from(KEY, 'hex');
}

function encrypt(plaintext) {
  if (!plaintext) return plaintext;
  if (!KEY) return plaintext; // Anahtar yoksa şifreleme yapma (geriye uyumluluk)
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, getKey(), iv);
  let encrypted = cipher.update(plaintext, 'utf8', 'base64');
  encrypted += cipher.final('base64');
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64')}:${tag.toString('base64')}:${encrypted}`;
}

function decrypt(ciphertext) {
  if (!ciphertext) return ciphertext;
  if (!KEY) return ciphertext;
  // Eğer ':' içermiyorsa şifrelenmemiş eski veri — olduğu gibi döndür
  if (!ciphertext.includes(':')) return ciphertext;
  try {
    const [ivB64, tagB64, data] = ciphertext.split(':');
    const iv = Buffer.from(ivB64, 'base64');
    const tag = Buffer.from(tagB64, 'base64');
    const decipher = crypto.createDecipheriv(ALGORITHM, getKey(), iv);
    decipher.setAuthTag(tag);
    let decrypted = decipher.update(data, 'base64', 'utf8');
    decrypted += decipher.final('utf8');
    return decrypted;
  } catch {
    // Şifre çözme başarısız — muhtemelen eski düz metin
    return ciphertext;
  }
}

module.exports = { encrypt, decrypt };
