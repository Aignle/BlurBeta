import net from 'node:net';

const host = process.env.OVERLAY_TEST_HOST ?? process.argv[2] ?? '127.0.0.1';
const port = Number(process.env.OVERLAY_TEST_PORT ?? process.argv[3] ?? 4510);

const socket = net.createConnection({ host, port });
let buffer = '';

socket.setEncoding('utf8');

socket.on('connect', () => {
  console.log(`[overlay-test] connected to ${host}:${port}`);
  send('overlay.client.hello', {
    clientName: 'overlay-test-client',
    clientVersion: '1.0.0',
    capabilities: ['heartbeat', 'snapshot'],
  });
  send('overlay.client.ready', {
    ready: true,
  });
});

socket.on('data', (chunk) => {
  buffer += chunk;
  while (true) {
    const newlineIndex = buffer.indexOf('\n');
    if (newlineIndex === -1) break;
    const raw = buffer.slice(0, newlineIndex).trim();
    buffer = buffer.slice(newlineIndex + 1);
    if (!raw) continue;
    const message = JSON.parse(raw);
    console.log('[overlay-test] <-', JSON.stringify(message));
    if (message.type === 'overlay.ping') {
      send('overlay.pong', {
        pingId: message.payload?.pingId,
      });
    }
  }
});

socket.on('close', () => {
  console.log('[overlay-test] connection closed');
});

socket.on('error', (err) => {
  console.error('[overlay-test] socket error:', err.message);
});

function send(type, payload) {
  socket.write(
    `${JSON.stringify({
      protocolVersion: 1,
      type,
      sentAt: new Date().toISOString(),
      payload,
    })}\n`
  );
}
