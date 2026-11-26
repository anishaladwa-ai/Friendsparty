// Vercel serverless function. Works with a Redis URL (node-redis) or an Upstash REST database.
const REST_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const REST_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const REDIS_URL = process.env.REDIS_URL ||
  Object.values(process.env).find((v) => typeof v === 'string' && /^rediss?:\/\//.test(v));
const KEY = 'party:items';

let client;
async function getClient() {
  if (client && client.isOpen) return client;
  const { createClient } = require('redis');
  client = createClient({ url: REDIS_URL });
  client.on('error', (e) => console.error('Redis client error', e));
  await client.connect();
  return client;
}

async function rest(command) {
  const r = await fetch(REST_URL, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + REST_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(command)
  });
  if (!r.ok) throw new Error('Redis REST error ' + r.status);
  return (await r.json()).result;
}

const db = {
  async all() {
    if (REDIS_URL) return Object.values(await (await getClient()).hGetAll(KEY));
    const flat = (await rest(['HGETALL', KEY])) || [];
    return flat.filter((_, i) => i % 2 === 1);
  },
  async get(id) {
    if (REDIS_URL) return (await getClient()).hGet(KEY, id);
    return rest(['HGET', KEY, id]);
  },
  async set(id, value) {
    if (REDIS_URL) return (await getClient()).hSet(KEY, id, value);
    return rest(['HSET', KEY, id, value]);
  },
  async del(id) {
    if (REDIS_URL) return (await getClient()).hDel(KEY, id);
    return rest(['HDEL', KEY, id]);
  }
};

function clean(v, max) {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!REDIS_URL && !(REST_URL && REST_TOKEN)) {
    return res.status(500).json({ error: 'Database is not connected yet.' });
  }
  try {
    let body = req.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
    body = body || {};

    if (req.method === 'GET') {
      const items = [];
      for (const raw of await db.all()) {
        try { items.push(JSON.parse(raw)); } catch (e) { /* skip bad row */ }
      }
      return res.status(200).json({ items });
    }

    if (req.method === 'POST') {
      const name = clean(body.name, 40);
      const item = clean(body.item, 80);
      const owner = clean(body.owner, 60);
      if (!name || !item || !owner) return res.status(400).json({ error: 'Missing fields.' });
      const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
      const entry = { id, name, item, owner, ts: Date.now() };
      await db.set(id, JSON.stringify(entry));
      return res.status(200).json({ item: entry });
    }

    if (req.method === 'PUT' || req.method === 'DELETE') {
      const id = clean(body.id, 40);
      const owner = clean(body.owner, 60);
      const raw = id ? await db.get(id) : null;
      if (!raw) return res.status(404).json({ error: 'Not found.' });
      const existing = JSON.parse(raw);
      if (existing.owner !== owner) return res.status(403).json({ error: 'Not your entry.' });

      if (req.method === 'DELETE') {
        await db.del(id);
        return res.status(200).json({ ok: true });
      }
      const name = clean(body.name, 40);
      const item = clean(body.item, 80);
      if (!name || !item) return res.status(400).json({ error: 'Missing fields.' });
      const updated = Object.assign({}, existing, { name, item });
      await db.set(id, JSON.stringify(updated));
      return res.status(200).json({ item: updated });
    }

    return res.status(405).json({ error: 'Method not allowed.' });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Something went wrong.' });
  }
};
