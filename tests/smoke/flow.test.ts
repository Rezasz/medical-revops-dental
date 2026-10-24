import { afterEach, describe, expect, it } from 'vitest';
import { buildTestApp, type TestApp } from '../../server/test/helpers.js';

// LD-10 extends this into the full flow: portal lead → opening message → chat → qualified →
// agent message → Bitrix calls → report counts.
let t: TestApp;
afterEach(async () => t?.cleanup());

describe('smoke', () => {
  it('boots the composed app over a real SQLite file', async () => {
    t = await buildTestApp();
    const res = await t.app.inject({ url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(t.db.prepare("SELECT COUNT(*) FROM schema_migrations WHERE name = '001_init.sql'").pluck().get()).toBe(1);
  });
});
