'use strict';

const MARKET_TOPICS = new Set([
  'market.snapshot','market.candles','market.orderbook','market.liquidity','market.phase','market.alert','market.radar','strategy.signal'
]);

function createMarketWebSocketServer({ httpServer, WebSocketServer, authenticateUpgrade, authorizeMarket, eventStore, heartbeatMs = 25000 }) {
  if (!httpServer || !WebSocketServer || typeof authenticateUpgrade !== 'function') {
    throw new TypeError('httpServer, WebSocketServer, and authenticateUpgrade are required');
  }
  const wss = new WebSocketServer({ noServer: true, clientTracking: true, maxPayload: 64 * 1024 });
  const clients = new Map();

  httpServer.on('upgrade', async (req, socket, head) => {
    let principal;
    try {
      if (new URL(req.url, 'http://localhost').pathname !== '/ws/market') return socket.destroy();
      principal = await authenticateUpgrade(req);
      if (!principal || !principal.userId) return socket.destroy();
    } catch (_) { return socket.destroy(); }

    wss.handleUpgrade(req, socket, head, ws => {
      const client = { ws, userId: String(principal.userId), markets: new Set(), timeframe: '5m', lastSequence: 0, isAlive: true };
      clients.set(ws, client);
      ws.on('pong', () => { client.isAlive = true; });
      ws.on('message', async raw => {
        let message;
        try { message = JSON.parse(raw.toString()); } catch (_) { return ws.close(1003, 'Invalid message'); }
        if (message.type === 'market.subscribe') {
          const requested = Array.isArray(message.markets) ? message.markets.slice(0, 7) : [];
          const allowed = [];
          client.markets.clear();
          client.timeframe = message.timeframe === '15m' ? '15m' : '5m';
          for (const market of requested) {
            if (typeof market === 'string' && await authorizeMarket(principal, market)) {
              client.markets.add(market); allowed.push(market);
            }
          }
          ws.send(JSON.stringify({ type:'market.subscribed', markets:allowed }));
        } else if (message.type === 'stream.resume') {
          client.lastSequence = Number.isSafeInteger(message.afterSequence) ? message.afterSequence : 0;
          if (eventStore && typeof eventStore.replayForUser === 'function') {
            const events = await eventStore.replayForUser({ userId:client.userId, afterSequence:client.lastSequence, limit:100 });
            for (const event of events) send(client, event);
          }
        } else if (message.type === 'event.ack' && eventStore && typeof eventStore.acknowledge === 'function') {
          await eventStore.acknowledge({ userId:client.userId, eventId:message.eventId });
        }
      });
      ws.on('close', () => clients.delete(ws));
      ws.on('error', () => clients.delete(ws));
    });
  });

  function send(client, event) {
    if (client.ws.readyState !== 1) return false;
    if (Number.isSafeInteger(event.sequence) && event.sequence <= client.lastSequence) return false;
    client.ws.send(JSON.stringify(event));
    if (Number.isSafeInteger(event.sequence)) client.lastSequence = event.sequence;
    return true;
  }

  function publishMarket(market, event) {
    if (!MARKET_TOPICS.has(event.type)) throw new Error('Unsupported market topic');
    let count = 0;
    for (const client of clients.values()) {
      if (client.markets.has(market) && (!event.timeframe || event.timeframe === client.timeframe) && send(client, { ...event, market })) count++;
    }
    return count;
  }

  function publishPrivate(userId, event) {
    let count = 0;
    for (const client of clients.values()) {
      if (client.userId === String(userId) && send(client, event)) count++;
    }
    return count;
  }

  const heartbeat = setInterval(() => {
    for (const client of clients.values()) {
      if (!client.isAlive) { client.ws.terminate(); clients.delete(client.ws); continue; }
      client.isAlive = false;
      client.ws.ping();
    }
  }, heartbeatMs);
  heartbeat.unref?.();

  function close() {
    clearInterval(heartbeat);
    for (const client of clients.values()) client.ws.close(1001, 'Server shutting down');
    clients.clear();
    wss.close();
  }

  return { publishMarket, publishPrivate, close, clientCount: () => clients.size };
}

module.exports = { MARKET_TOPICS, createMarketWebSocketServer };
