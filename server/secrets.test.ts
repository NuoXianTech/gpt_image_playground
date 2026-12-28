import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { decryptSecret, encryptSecret, loadSecretKey } from './secrets'

describe('配置密钥', () => {
  it('加密使用随机 IV，支持中文且不保留明文', () => {
    const key = randomBytes(32)
    const value = '邮件密码-test-123'
    const first = encryptSecret(value, key)
    const second = encryptSecret(value, key)
    expect(first).not.toContain(value)
    expect(first).not.toBe(second)
    expect(decryptSecret(first, key)).toBe(value)
    expect(encryptSecret('', key)).toBe('')
    expect(decryptSecret('', key)).toBe('')
  })

  it('拒绝错误密钥、被篡改或无效的密文', () => {
    const key = randomBytes(32)
    const encrypted = encryptSecret('smtp-secret', key)
    expect(() => decryptSecret(encrypted, randomBytes(32))).toThrow()
    const parts = encrypted.split(':')
    parts[2] = '00'.repeat(16)
    expect(() => decryptSecret(parts.join(':'), key)).toThrow()
    for (const value of ['plaintext', 'v1:00:00:00', 'v1:' + '00'.repeat(12) + ':' + '00'.repeat(16) + ':x']) {
      expect(() => decryptSecret(value, key)).toThrow()
    }
  })

  it('重启复用密钥，拒绝损坏文件而不覆盖', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gip-secret-test-'))
    const path = join(dir, 'secret.key')
    try {
      const first = loadSecretKey(path)
      const encrypted = encryptSecret('test-secret', first)
      expect(first).toHaveLength(32)
      expect(loadSecretKey(path)).toEqual(first)
      expect(decryptSecret(encrypted, loadSecretKey(path))).toBe('test-secret')
      writeFileSync(path, 'broken')
      expect(() => loadSecretKey(path)).toThrow('密钥文件格式不正确')
      expect(readFileSync(path, 'utf8')).toBe('broken')
    } finally {
      unlinkSync(path)
      rmdirSync(dir)
    }
  })
})
