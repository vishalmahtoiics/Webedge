import { describe, expect, it } from 'vitest';
import { deviceTokenFrom } from './browser-credential';

/** What stands between any website the owner visits and their assistant. */
describe('the device token on a live connection', () => {
  const cookie = 'we_a_at=staff; we_v_dt=wed_abc';

  it('takes an app’s header', () => {
    expect(deviceTokenFrom({ authorization: 'Bearer wed_app' })).toBe('wed_app');
    expect(deviceTokenFrom({ authorization: 'Basic wed_app', cookie, origin: 'https://a.test', host: 'a.test' })).toBeNull();
  });

  it('takes a cookie from a page on the same host', () => {
    expect(deviceTokenFrom({ cookie, origin: 'https://panel.test', host: 'panel.test' })).toBe('wed_abc');
    expect(deviceTokenFrom({ cookie, origin: 'https://panel.test', host: '127.0.0.1:4000', 'x-forwarded-host': 'panel.test' })).toBe('wed_abc');
    expect(deviceTokenFrom({ cookie, origin: 'https://panel.test', 'x-forwarded-host': 'Panel.test:443' })).toBe('wed_abc');
    expect(deviceTokenFrom({ cookie, origin: 'http://localhost:3000', host: 'localhost:3000' })).toBe('wed_abc');
  });

  it('ignores the cookie from anywhere else', () => {
    for (const origin of ['https://evil.test', 'https://panel.test.evil.test', 'https://x.panel.test', 'https://panel.test:8443', 'null', undefined]) {
      expect(deviceTokenFrom({ cookie, origin, host: 'panel.test' }), String(origin)).toBeNull();
    }
    // The page is on the internal address's name, not the one that was asked for.
    expect(deviceTokenFrom({ cookie, origin: 'http://127.0.0.1:4000', host: '127.0.0.1:4000', 'x-forwarded-host': 'panel.test' })).toBeNull();
  });

  it('does not mistake another cookie for it', () => {
    expect(deviceTokenFrom({ cookie: 'xwe_v_dt=wed_abc; we_v_dt=', origin: 'https://a.test', host: 'a.test' })).toBeNull();
  });
});
