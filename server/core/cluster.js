import { CLUSTER_EVENTS } from '../config.js';
import { db, sql } from '../services/db.js';

const CHANNEL = 'todo_cluster';
const INSTANCE_ID = Bun.randomUUIDv7();

const MAX_PAYLOAD_BYTES = 7900;

const handlers = new Map();
let subscription = null;

export function onClusterEvent(kind, handler) {
  handlers.set(kind, handler);
}

function receive(payload) {
  let message;
  try {
    message = JSON.parse(payload);
  } catch {
    return;
  }
  if (message?.from === INSTANCE_ID) return;

  try {
    handlers.get(message.kind)?.(message.data);
  } catch (err) {
    console.error(`[CLUSTER] handler failed kind=${message.kind}:`, err);
  }
}

export async function startClusterEvents() {
  if (!CLUSTER_EVENTS || subscription) return;
  subscription = await sql().listen(CHANNEL, receive);
  console.log(`[CLUSTER] listening channel=${CHANNEL} instance=${INSTANCE_ID}`);
}

export async function stopClusterEvents() {
  const current = subscription;
  subscription = null;
  await current?.unlisten();
}

export function broadcast(kind, data) {
  if (!subscription) return true;
  const payload = JSON.stringify({ from: INSTANCE_ID, kind, data });
  if (Buffer.byteLength(payload) > MAX_PAYLOAD_BYTES) return false;
  db()
    .run('SELECT pg_notify(?, ?)', CHANNEL, payload)
    .catch(err => console.error('[CLUSTER] notify failed:', err));
  return true;
}
