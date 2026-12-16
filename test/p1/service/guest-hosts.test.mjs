import test from 'node:test';
import assert from 'node:assert/strict';

import { startGuestHost } from '../../../packages/shell/src/host/ssh-remote/guest-hosts.js';

const NODE = '/home/u/.nvm/versions/node/v26.13.0/bin/node';
const DSH = '/home/u/.nvm/versions/node/v26.13.0/bin/dsh';

test('starting a guest Host puts the nvm bin directory on its PATH', async () => {
  const requests = [];
  const channel = { async exec(request) { requests.push(request); return { code: 0, stdout: '', stderr: '' }; } };
  await startGuestHost(channel, { interpreter: { node: NODE, dsh: DSH }, profileId: 'web', workspace: '/home/u/project' });
  assert.equal(requests[0].command, 'sh');
  assert.equal(requests[0].args[0], '-lc');
  const line = requests[0].args[1];
  assert.match(line, /^PATH='\/home\/u\/\.nvm\/versions\/node\/v26\.13\.0\/bin':"\$PATH"; export PATH; cd '\/home\/u\/project' && /u);
  assert.match(line, /setsid '\/home\/u\/\.nvm\/versions\/node\/v26\.13\.0\/bin\/node' '\/home\/u\/\.nvm\/versions\/node\/v26\.13\.0\/bin\/dsh' '--profile' 'web' '--host' '127\.0\.0\.1' '--port' '0' '--no-open'/u);
});

test('starting a guest Host rejects a relative workspace before any remote command', async () => {
  const channel = { async exec() { throw new Error('no command expected'); } };
  await assert.rejects(
    startGuestHost(channel, { interpreter: { node: NODE, dsh: DSH }, profileId: 'web', workspace: 'project' }),
    (error) => error.code === 'INVALID_REQUEST',
  );
});
