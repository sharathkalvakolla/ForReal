const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const request = require('supertest');
const { io: createSocket } = require('socket.io-client');

let mongo;
let app;
let server;
let socketServer;
let socketUrl;

const sockets = [];
const password = 'correct-horse-42';

let owner;
let guest;

let privateDebate;
let inviteOnlyDebate;
let publicDebate;
let anonymousDebate;

const register = async (username) => {
  const res = await request(app)
    .post('/api/auth/register')
    .send({
      username,
      email: `${username}@example.com`,
      password,
    });

  assert.equal(res.status, 201, res.body.message);

  return {
    token: res.body.data.accessToken,
    id: res.body.data._id,
  };
};

const createDebate = async (visibility, creatorId) => {
  const Debate = require('../models/Debate');

  return Debate.create({
    title: `${visibility} socket test debate`,
    description: 'Testing Socket.IO debate room authorization.',
    category: 'Technology',
    creator: creatorId,
    options: [
      { label: 'Yes' },
      { label: 'No' },
    ],
    duration: 60,
    lifecycle: {
      endsAt: new Date(Date.now() + 60 * 60 * 1000),
    },
    visibility,
  });
};

const connectSocket = async (token) => {
  const socket = createSocket(socketUrl, {
    auth: { token },
    transports: ['websocket'],
    reconnection: false,
  });

  sockets.push(socket);

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('Socket connection timed out'));
    }, 5000);

    socket.once('connect', () => {
      clearTimeout(timer);
      resolve();
    });

    socket.once('connect_error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });

  return socket;
};

const joinDebate = (socket, debateId) => new Promise((resolve, reject) => {
  socket.timeout(3000).emit('join_debate', debateId, (error, response) => {
    if (error) {
      reject(error);
      return;
    }

    resolve(response);
  });
});

before(async () => {
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = 'test-secret-that-is-definitely-long-enough-123';
  process.env.CLIENT_URL = 'http://localhost:5173';
  process.env.AUTH_RATE_LIMIT_MAX = '1000';

  mongo = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongo.getUri();

  await mongoose.connect(process.env.MONGODB_URI);

  const { createApp } = require('../app');
  const { initSocket } = require('../sockets');

  app = createApp();
  server = http.createServer(app);

  socketServer = initSocket(server);

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, resolve);
  });

  socketUrl = `http://127.0.0.1:${server.address().port}`;

  owner = await register('socket_owner');
  guest = await register('socket_guest');

  privateDebate = await createDebate('private', owner.id);
  inviteOnlyDebate = await createDebate('invite_only', owner.id);
  publicDebate = await createDebate('public', owner.id);
  anonymousDebate = await createDebate('anonymous', owner.id);
});

after(async () => {
  sockets.forEach((socket) => socket.disconnect());

  if (socketServer) {
    await new Promise((resolve) => socketServer.close(resolve));
  }

  await mongoose.disconnect();
  await mongo?.stop();
});

test('Socket.IO enforces debate room access permissions', async () => {
  const ownerSocket = await connectSocket(owner.token);
  const guestSocket = await connectSocket(guest.token);

  // The debate creator can access their private debate.
  const ownerPrivate = await joinDebate(ownerSocket, String(privateDebate._id));
  assert.deepEqual(ownerPrivate, { joined: true });

  // Another authenticated user cannot access that private debate.
  const guestPrivate = await joinDebate(guestSocket, String(privateDebate._id));
  assert.deepEqual(guestPrivate, { joined: false });

  // A guest denied access must not receive private debate room events.
  let guestReceivedPrivateEvent = false;

  const onPrivateTyping = () => {
    guestReceivedPrivateEvent = true;
  };

  guestSocket.on('debate_typing', onPrivateTyping);

  ownerSocket.emit('debate_typing', {
    debateId: String(privateDebate._id),
    username: 'socket_owner',
  });

  await new Promise((resolve) => setTimeout(resolve, 300));

  guestSocket.off('debate_typing', onPrivateTyping);

  assert.equal(
    guestReceivedPrivateEvent,
    false,
    'Unauthorized guests must not receive private debate events',
  );

  // Invite-only debates follow the existing access helper policy.
  const guestInviteOnly = await joinDebate(guestSocket, String(inviteOnlyDebate._id));
  assert.deepEqual(guestInviteOnly, { joined: false });

  const ownerInviteOnly = await joinDebate(ownerSocket, String(inviteOnlyDebate._id));
  assert.deepEqual(ownerInviteOnly, { joined: true });

  // Public and anonymous debates are accessible to authenticated users.
  const guestPublic = await joinDebate(guestSocket, String(publicDebate._id));
  assert.deepEqual(guestPublic, { joined: true });

  const guestAnonymous = await joinDebate(guestSocket, String(anonymousDebate._id));
  assert.deepEqual(guestAnonymous, { joined: true });

  // A valid-looking but nonexistent debate ID must be rejected.
  const nonexistent = await joinDebate(
    guestSocket,
    new mongoose.Types.ObjectId().toString(),
  );
  assert.deepEqual(nonexistent, { joined: false });

  // Invalid IDs must also be rejected.
  const invalid = await joinDebate(guestSocket, 'not-a-valid-id');
  assert.deepEqual(invalid, { joined: false });
});
