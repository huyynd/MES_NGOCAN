// [HR-G2] Kiosk chấm công — 2026-10-23, CHƯA PHÁT HÀNH (file mới)
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hr-photos-'));
process.env.PHOTO_STORE = 'local';
process.env.PHOTO_DIR = tmp;
process.env.PHOTO_URL_SECRET = 'test-secret-' + 'x'.repeat(16);
const ps = require('../src/core/lib/photoStore');

after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), Buffer.alloc(20)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(20)]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);

test('sniffMime nhận WebP / JPEG theo magic bytes, từ chối PNG / rác', () => {
  assert.equal(ps.sniffMime(WEBP), 'image/webp');
  assert.equal(ps.sniffMime(JPEG), 'image/jpeg');
  assert.equal(ps.sniffMime(PNG), null);
  assert.equal(ps.sniffMime(Buffer.from('<script>')), null);
});

test('makeKey theo ngày (giờ VN), đuôi đúng mime', () => {
  const k = ps.makeKey(new Date('2026-10-22T18:30:00Z'), 'image/webp'); // = 01:30 ngày 23/10 giờ VN
  assert.match(k, /^2026\/10\/23\/[0-9a-f-]{36}\.webp$/);
  assert.match(ps.makeKey(new Date(), 'image/jpeg'), /\.jpg$/);
});

test('local: lưu → đọc → xóa', async () => {
  const key = ps.makeKey(new Date(), 'image/webp');
  await ps.save(key, WEBP, 'image/webp');
  assert.ok((await ps.read(key)).equals(WEBP));
  await ps.remove(key);
  await assert.rejects(ps.read(key));
  await ps.remove(key); // xóa lần 2 không lỗi
});

test('chặn key lạ / path traversal', async () => {
  for (const bad of ['../../etc/passwd', '2026/10/23/../../x.webp', '/abs.webp', '2026/10/23/abc.png', '']) {
    await assert.rejects(ps.save(bad, WEBP, 'image/webp'), /không hợp lệ/);
    await assert.rejects(ps.read(bad), /không hợp lệ/);
  }
});

test('ký URL: đúng thì qua, sai id / sai chữ ký / hết hạn thì trượt', () => {
  const id = '11111111-1111-1111-1111-111111111111';
  const { exp, sig } = ps.signPhoto(id, 60);
  assert.equal(ps.verifyPhoto(id, exp, sig), true);
  assert.equal(ps.verifyPhoto('22222222-2222-2222-2222-222222222222', exp, sig), false);
  assert.equal(ps.verifyPhoto(id, exp, sig.slice(0, -2) + 'AA'), false);
  assert.equal(ps.verifyPhoto(id, String(Math.floor(Date.now() / 1000) - 1), ps.signPhoto(id, -1).sig), false);
  assert.equal(ps.verifyPhoto(id, 'abc', sig), false);
});

test('supabase driver: gọi đúng endpoint Storage, không lộ key ra lỗi', async () => {
  const calls = [];
  const fakeFetch = async (url, opts) => {
    calls.push({ url, method: opts.method, auth: opts.headers.Authorization });
    if (opts.method === 'GET') return { ok: true, arrayBuffer: async () => WEBP };
    return { ok: true, text: async () => '' };
  };
  const sb = ps.createSupabaseDriver({ url: 'https://abc.supabase.co', key: 'svc', bucket: 'hr-photos', fetchImpl: fakeFetch });
  const key = ps.makeKey(new Date(), 'image/webp');
  await sb.save(key, WEBP, 'image/webp');
  assert.ok((await sb.read(key)).equals(WEBP));
  await sb.remove(key);
  assert.equal(calls[0].url, `https://abc.supabase.co/storage/v1/object/hr-photos/${key}`);
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].auth, 'Bearer svc');
  assert.equal(calls[2].method, 'DELETE');
  const failing = ps.createSupabaseDriver({ url: 'https://abc.supabase.co', key: 'svc', bucket: 'b',
    fetchImpl: async () => ({ ok: false, status: 500, text: async () => 'boom' }) });
  await assert.rejects(failing.save(key, WEBP, 'image/webp'), (e) => !String(e.message).includes('svc'));
});
