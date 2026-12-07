const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PBKDF2_ITERATIONS = 100000;
const KEY_LEN = 32; // AES-256
const IV_LEN = 12; // GCM recommended
const AUTH_TAG_LEN = 16;
const SALT_LEN = 16;

const VERIFIER_PLAINTEXT = Buffer.from('MEDIA_TAG_MANAGER_VERIFIER_v1', 'utf8');

let derivedKey = null; // in-memory only, never persisted

/**
 * Derive a 256-bit key from a master password and salt using PBKDF2-SHA256.
 */
function deriveKey(password, salt) {
  return crypto.pbkdf2Sync(password, salt, PBKDF2_ITERATIONS, KEY_LEN, 'sha256');
}

/**
 * Generate a random salt.
 */
function generateSalt() {
  return crypto.randomBytes(SALT_LEN);
}

/**
 * Encrypt a known plaintext to create a verifier block.
 * Used to check password correctness on unlock.
 */
function createVerifier(key) {
  const iv = crypto.randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(VERIFIER_PLAINTEXT), cipher.final()]);
  const tag = cipher.getAuthTag();
  return { iv: iv.toString('hex'), tag: tag.toString('hex'), data: enc.toString('hex') };
}

/**
 * Verify a password against stored salt + verifier.
 * Returns the derived key if correct, null otherwise.
 */
function verifyPassword(password, saltHex, verifier) {
  const key = deriveKey(password, Buffer.from(saltHex, 'hex'));
  try {
    const iv = Buffer.from(verifier.iv, 'hex');
    const tag = Buffer.from(verifier.tag, 'hex');
    const data = Buffer.from(verifier.data, 'hex');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const dec = Buffer.concat([decipher.update(data), decipher.final()]);
    if (dec.equals(VERIFIER_PLAINTEXT)) {
      return key;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Set the in-memory derived key after successful unlock.
 */
function setKey(key) {
  derivedKey = key;
}

function clearKey() {
  derivedKey = null;
}

function hasKey() {
  return derivedKey !== null;
}

/**
 * 返回当前解锁后的主密钥（仅内存，不落盘）。
 * 用于「导出加密数据时密码留空 = 用主密码」的场景。
 */
function getKey() {
  return derivedKey;
}

function ensureKey() {
  if (!derivedKey) throw new Error('NOT_UNLOCKED');
  return derivedKey;
}

/**
 * Encrypt a buffer with an explicit key (used when re-encrypting under a new password).
 * Layout: [IV 12B][authTag 16B][ciphertext]
 */
function encryptBufferWith(key, buffer) {
  const iv = crypto.randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(buffer), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, ciphertext]);
}

/**
 * Decrypt a buffer with an explicit key.
 */
function decryptBufferWith(key, encrypted) {
  if (encrypted.length < IV_LEN + AUTH_TAG_LEN) {
    throw new Error('Invalid encrypted file (too short)');
  }
  const iv = encrypted.subarray(0, IV_LEN);
  const tag = encrypted.subarray(IV_LEN, IV_LEN + AUTH_TAG_LEN);
  const ciphertext = encrypted.subarray(IV_LEN + AUTH_TAG_LEN);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

/**
 * Encrypt a buffer (media file content).
 * Returns a buffer laid out as: [IV 12B][authTag 16B][ciphertext]
 */
function encryptBuffer(buffer) {
  return encryptBufferWith(ensureKey(), buffer);
}

/**
 * Decrypt a buffer previously produced by encryptBuffer.
 */
function decryptBuffer(encrypted) {
  return decryptBufferWith(ensureKey(), encrypted);
}

/**
 * Encrypt a source file and write the encrypted result to destPath.
 */
async function encryptFileTo(sourcePath, destPath) {
  const data = await fs.promises.readFile(sourcePath);
  const enc = encryptBuffer(data);
  await fs.promises.writeFile(destPath, enc);
  return enc.length;
}

/**
 * Read an encrypted media file and return the decrypted buffer.
 */
function getMediaBuffer(encryptedPath) {
  const enc = fs.readFileSync(encryptedPath);
  return decryptBuffer(enc);
}

module.exports = {
  deriveKey,
  generateSalt,
  createVerifier,
  verifyPassword,
  setKey,
  clearKey,
  hasKey,
  getKey,
  ensureKey,
  encryptBuffer,
  decryptBuffer,
  encryptBufferWith,
  decryptBufferWith,
  encryptFileTo,
  getMediaBuffer,
};
