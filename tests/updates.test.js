import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRelease, updateState } from '../src/lib/updateState.js';

test('reads the version code and APK link from the release', () => {
  const r = parseRelease({ tag_name: 'android-v1.0.17', assets: [{ name: 'TrackLockPro.apk', browser_download_url: 'https://github.com/x/TrackLockPro.apk' }] });
  assert.deepEqual(r, { code: 17, name: '1.0.17', url: 'https://github.com/x/TrackLockPro.apk' });
  assert.equal(parseRelease({ tag_name: 'windows', assets: [] }), null);
});
test('none / available / required', () => {
  const l = { code: 17 };
  assert.equal(updateState(17, l, 0), 'none');
  assert.equal(updateState(16, l, 0), 'available');
  assert.equal(updateState(16, l, 15), 'available');
  assert.equal(updateState(14, l, 15), 'required');
  assert.equal(updateState(16, null, 0), 'none');
});
