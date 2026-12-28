import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'

const SCRYPT_COST = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }
const DUMMY_HASH = `scrypt$32768$8$3$${'0'.repeat(32)}$${'0'.repeat(64)}`

function derivePassword(password: string, salt: string) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 32, SCRYPT_COST, (err, key) => err ? reject(err) : resolve(key))
  })
}

export function normalizeEmail(value: unknown) {
  if (typeof value !== 'string') return null
  const email = value.trim().toLowerCase()
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null
}

export async function hashPassword(password: string) {
  const salt = randomBytes(16).toString('hex')
  const key = await derivePassword(password, salt)
  return `scrypt$32768$8$3$${salt}$${key.toString('hex')}`
}

export async function verifyPassword(password: string, hash: string | undefined) {
  const value = hash ?? DUMMY_HASH
  const match = /^scrypt\$32768\$8\$3\$([a-f0-9]{32})\$([a-f0-9]{64})$/.exec(value)
  if (!match) return false
  const key = await derivePassword(password, match[1])
  return timingSafeEqual(key, Buffer.from(match[2], 'hex')) && Boolean(hash)
}

export function hashToken(token: string) {
  return createHash('sha256').update(token).digest('hex')
}
