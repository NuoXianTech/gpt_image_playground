import { defineQueries } from './queries.ts'

export const imageQueries = defineQueries((db) => ({
  forRequest: db.prepare(`
    SELECT id, mime, metadata
    FROM generation_images
    WHERE request_id = ? AND expires_at > ?
    ORDER BY rowid
  `),
  accessible: db.prepare(`
    SELECT i.id, i.mime
    FROM generation_images i JOIN generation_requests r ON i.request_id = r.id
    WHERE i.id = ? AND i.expires_at > ?
    AND (r.user_id = ? OR ? = 'admin')
  `),
  count: db.prepare('SELECT COUNT(*) AS total FROM generation_images WHERE expires_at > ?'),
  page: db.prepare(`
    SELECT i.*, u.email, r.channel, r.model
    FROM generation_images i JOIN generation_requests r ON r.id = i.request_id
    JOIN users u ON u.id = r.user_id
    WHERE i.expires_at > ?
    ORDER BY i.created_at DESC, i.rowid DESC LIMIT ? OFFSET ?
  `),
  removeActive: db.prepare('DELETE FROM generation_images WHERE id = ? AND expires_at > ?'),
  removeExpired: db.prepare(`
    DELETE FROM generation_images WHERE id IN (
      SELECT id FROM generation_images WHERE expires_at <= ? ORDER BY expires_at LIMIT 500
    ) RETURNING id
  `),
  exists: db.prepare('SELECT 1 FROM generation_images WHERE id = ?'),
  insert: db.prepare(`
    INSERT INTO generation_images (id, request_id, mime, width, height, bytes, metadata, created_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `),
}))
