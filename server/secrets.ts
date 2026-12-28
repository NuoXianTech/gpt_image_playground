import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'

export function loadSecretKey(path: string) {
  try {
    const key = readFileSync(path)
    if (key.length !== 32) throw new Error('密钥文件格式不正确')
    return key
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    const key = randomBytes(32)
    try {
      writeFileSync(path, key, { flag: 'wx', mode: 0o600 })
      return key
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
      const saved = readFileSync(path)
      if (saved.length !== 32) throw new Error('密钥文件格式不正确')
      return saved
    }
  }
}

export function encryptSecret(value: string, key: Buffer) {
  if (!value) return ''
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
  return ['v1', iv.toString('hex'), cipher.getAuthTag().toString('hex'), encrypted.toString('hex')].join(':')
}

export function decryptSecret(value: string, key: Buffer) {
  if (!value) return ''
  const parts = value.split(':')
  if (parts.length !== 4 || parts[0] !== 'v1' || !/^[a-f0-9]{24}$/.test(parts[1]) || !/^[a-f0-9]{32}$/.test(parts[2]) || !/^(?:[a-f0-9]{2})+$/.test(parts[3])) throw new Error('密文格式不正确')
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(parts[1], 'hex'))
  decipher.setAuthTag(Buffer.from(parts[2], 'hex'))
  return Buffer.concat([decipher.update(Buffer.from(parts[3], 'hex')), decipher.final()]).toString('utf8')
}
