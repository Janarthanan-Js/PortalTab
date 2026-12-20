
(() => {
  'use strict';

  // ============================================================
  // CONFIGURATION
  // ============================================================

  const CHANNEL_NAME = 'portaltab-sync';

  const MSG = {
    HELLO: 'hello',
    HELLO_ACK: 'hello-ack',
    HEARTBEAT: 'heartbeat',
    BOUNDS: 'bounds',
    BYE: 'bye',
    HANDOFF: 'handoff',
    ACK: 'handoff-ack',
    CANCEL: 'handoff-cancel'
  };

  const OPPOSITE_SIDE = {
    left: 'right',
    right: 'left',
    top: 'bottom',
    bottom: 'top'
  };

  const HEARTBEAT_MS = 500;
  const PEER_TIMEOUT_MS = 1500;
  const EDGE_TOLERANCE_PX = 48;
  const MIN_OVERLAP_PX = 60;

  const BALL_RADIUS = 14;
  const GRAVITY = 220;
  const MAX_SPEED = 1700;
  const MIN_FLICK_SPEED = 260;

  const ACK_TIMEOUT_MS = 1200;
  const SEEN_TTL_MS = 8000;

  const TRAIL_TTL_MS = 420;
  const MAX_TRAIL_POINTS = 48;

  const DEFAULT_VX = 420;
  const DEFAULT_VY = 190;

  // ============================================================
  // DOM ELEMENTS
  // ============================================================

  const canvas = document.getElementById('stage');

  if (!canvas) {
    throw new Error('PortalTab: Canvas element #stage was not found.');
  }

  const ctx = canvas.getContext('2d');

  if (!ctx) {
    throw new Error('PortalTab: Canvas 2D context is unavailable.');
  }

  const ui = {
    statusDot: document.getElementById('status-dot'),
    statusText: document.getElementById('status-text'),
    windowId: document.getElementById('window-id'),
    ballState: document.getElementById('ball-state'),
    geometry: document.getElementById('geometry'),

    edgeLeft: document.getElementById('edge-left'),
    edgeRight: document.getElementById('edge-right'),
    edgeTop: document.getElementById('edge-top'),
    edgeBottom: document.getElementById('edge-bottom'),

    spawn: document.getElementById('spawn')
  };

  if (!ui.spawn) {
    throw new Error('PortalTab: Spawn button #spawn was not found.');
  }

  // ============================================================
  // APPLICATION STATE
  // ============================================================

  function makeId() {
    try {
      if (
        globalThis.crypto &&
        typeof globalThis.crypto.randomUUID === 'function'
      ) {
        return globalThis.crypto.randomUUID();
      }
    } catch (error) {
      // Fall through to fallback ID.
    }

    return (
      `${Date.now().toString(36)}-` +
      Math.random().toString(36).slice(2, 10)
    );
  }

  function shorten(value) {
    return String(value)
      .replace(/-/g, '')
      .slice(0, 8)
      .toUpperCase();
  }

  const id = makeId();
  const shortId = shorten(id);

  const peers = new Map();
  const balls = new Map();
  const pendingHandoffs = new Map();
  const seenHandoffs = new Map();
  const lastHelloAck = new Map();

  let channel = null;

  let bounds = getWindowBounds();

  let portals = {
    left: null,
    right: null,
    top: null,
    bottom: null
  };

  let drag = null;

  let rafId = 0;
  let heartbeatId = 0;

  let lastFrame = performance.now();
  let lastHudUpdate = 0;

  let toast = {
    text: '',
    until: 0
  };

  let destroyed = false;

  // ============================================================
  // UTILITIES
  // ============================================================

  function clamp(value, min, max) {
    return Math.min(Math.max(value, min), max);
  }

  function getWindowBounds() {
    const chromeOffsetY = Math.max(
      0,
      (window.outerHeight || window.innerHeight) -
        window.innerHeight
    );

    return {
      id,

      x: Math.round(
        Number.isFinite(window.screenX)
          ? window.screenX
          : 0
      ),

      y: Math.round(
        (Number.isFinite(window.screenY)
          ? window.screenY
          : 0) + chromeOffsetY
      ),

      width: Math.max(
        1,
        Math.round(window.innerWidth)
      ),

      height: Math.max(
        1,
        Math.round(window.innerHeight)
      ),

      timestamp: Date.now()
    };
  }

  function boundsEqual(a, b) {
    return (
      a.x === b.x &&
      a.y === b.y &&
      a.width === b.width &&
      a.height === b.height
    );
  }

  function post(type, extra) {
    if (!channel) return;

    const packet = {
      type,
      from: id,
      bounds: getWindowBounds(),
      sentAt: Date.now()
    };

    if (extra) {
      Object.assign(packet, extra);
    }

    try {
      channel.postMessage(packet);
    } catch (error) {
      console.warn('PortalTab: Message could not be sent.', error);
    }
  }

  function flash(text) {
    toast = {
      text,
      until: performance.now() + 1700
    };
  }

  // ============================================================
  // PEER DISCOVERY
  // ============================================================

  function notePeer(from, peerBounds) {
    if (
      typeof from !== 'string' ||
      !peerBounds ||
      !Number.isFinite(peerBounds.x) ||
      !Number.isFinite(peerBounds.y) ||
      !Number.isFinite(peerBounds.width) ||
      !Number.isFinite(peerBounds.height)
    ) {
      return;
    }

    const existing = peers.get(from);

    if (existing) {
      existing.bounds = peerBounds;
      existing.lastSeen = Date.now();
    } else {
      peers.set(from, {
        id: from,
        bounds: peerBounds,
        lastSeen: Date.now()
      });
    }
  }

  function getFreshPeers() {
    const now = Date.now();

    for (const [peerId, peer] of peers) {
      if (now - peer.lastSeen > PEER_TIMEOUT_MS) {
        peers.delete(peerId);
      }
    }

    return [...peers.values()].sort(
      (a, b) => b.lastSeen - a.lastSeen
    );
  }

  // ============================================================
  // PORTAL GEOMETRY
  // ============================================================

  function portalSidesFor(other) {
    if (!other || other.id === id) {
      return [];
    }

    const verticalOverlap =
      Math.min(
        bounds.y + bounds.height,
        other.y + other.height
      ) -
      Math.max(bounds.y, other.y);

    const horizontalOverlap =
      Math.min(
        bounds.x + bounds.width,
        other.x + other.width
      ) -
      Math.max(bounds.x, other.x);

    const minimumVerticalOverlap = Math.min(
      MIN_OVERLAP_PX,
      Math.min(bounds.height, other.height) * 0.2
    );

    const minimumHorizontalOverlap = Math.min(
      MIN_OVERLAP_PX,
      Math.min(bounds.width, other.width) * 0.2
    );

    const sides = [];

    if (verticalOverlap >= minimumVerticalOverlap) {
      if (
        Math.abs(
          other.x + other.width - bounds.x
        ) <= EDGE_TOLERANCE_PX
      ) {
        sides.push('left');
      }

      if (
        Math.abs(
          bounds.x + bounds.width - other.x
        ) <= EDGE_TOLERANCE_PX
      ) {
        sides.push('right');
      }
    }

    if (horizontalOverlap >= minimumHorizontalOverlap) {
      if (
        Math.abs(
          other.y + other.height - bounds.y
        ) <= EDGE_TOLERANCE_PX
      ) {
        sides.push('top');
      }

      if (
        Math.abs(
          bounds.y + bounds.height - other.y
        ) <= EDGE_TOLERANCE_PX
      ) {
        sides.push('bottom');
      }
    }

    return sides;
  }

  function recomputePortals() {
    const next = {
      left: null,
      right: null,
      top: null,
      bottom: null
    };

    for (const peer of getFreshPeers()) {
      for (const side of portalSidesFor(peer.bounds)) {
        if (!next[side]) {
          next[side] = peer.id;
        }
      }
    }

    const changed = [
      'left',
      'right',
      'top',
      'bottom'
    ].some((side) => next[side] !== portals[side]);

    portals = next;

    if (changed) {
      updateHud();
    }

    return changed;
  }

  function isStreaming(side) {
    for (const lock of pendingHandoffs.values()) {
      if (lock.side === side) {
        return true;
      }
    }

    return false;
  }

  // ============================================================
  // HANDOFF DUPLICATE PROTECTION
  // ============================================================

  function pruneSeenHandoffs() {
    const now = performance.now();

    for (const [nonce, expiry] of seenHandoffs) {
      if (now > expiry) {
        seenHandoffs.delete(nonce);
      }
    }
  }

  // ============================================================
  // MESSAGE HANDLING
  // ============================================================

  function handleMessage(event) {
    if (destroyed) return;

    const msg = event.data;

    if (
      !msg ||
      typeof msg !== 'object' ||
      typeof msg.from !== 'string' ||
      msg.from === id
    ) {
      return;
    }

    if (msg.type === MSG.BYE) {
      peers.delete(msg.from);
      recomputePortals();
      updateHud();
      return;
    }

    notePeer(msg.from, msg.bounds);

    switch (msg.type) {
      case MSG.HELLO: {
        if (
          Date.now() -
            (lastHelloAck.get(msg.from) || 0) >
          1000
        ) {
          lastHelloAck.set(msg.from, Date.now());

          post(MSG.HELLO_ACK, {
            to: msg.from
          });
        }

        break;
      }

      case MSG.HELLO_ACK:
      case MSG.HEARTBEAT:
      case MSG.BOUNDS:
        break;

      case MSG.HANDOFF:
        receiveHandoff(msg);
        break;

      case MSG.ACK: {
        if (msg.to !== id) break;

        const lock = pendingHandoffs.get(msg.ballId);

        if (
          lock &&
          lock.nonce === msg.nonce &&
          lock.to === msg.from
        ) {
          pendingHandoffs.delete(msg.ballId);
          balls.delete(msg.ballId);

          flash('Handoff complete');
          updateHud();
        }

        break;
      }

      case MSG.CANCEL: {
        if (msg.to !== id) break;

        const ball = balls.get(msg.ballId);

        if (
          ball &&
          ball.nonce === msg.nonce
        ) {
          balls.delete(msg.ballId);

          flash('Handoff cancelled');
          updateHud();
        }

        break;
      }

      default:
        break;
    }

    recomputePortals();
  }

  // ============================================================
  // RECEIVE HANDOFF
  // ============================================================

  function receiveHandoff(msg) {
    if (
      msg.to !== id ||
      typeof msg.from !== 'string' ||
      typeof msg.ballId !== 'string' ||
      typeof msg.nonce !== 'string' ||
      !msg.nonce ||
      !Number.isFinite(msg.screenX) ||
      !Number.isFinite(msg.screenY) ||
      !Number.isFinite(msg.vx) ||
      !Number.isFinite(msg.vy)
    ) {
      return;
    }

    // Duplicate handoff: acknowledge without spawning another ball.
    if (seenHandoffs.has(msg.nonce)) {
      post(MSG.ACK, {
        to: msg.from,
        nonce: msg.nonce,
        ballId: msg.ballId
      });

      return;
    }

    if (
      !Object.prototype.hasOwnProperty.call(
        OPPOSITE_SIDE,
        msg.side
      )
    ) {
      return;
    }

    const receiveSide = OPPOSITE_SIDE[msg.side];

    if (portals[receiveSide] !== msg.from) {
      recomputePortals();

      if (portals[receiveSide] !== msg.from) {
        return;
      }
    }

    seenHandoffs.set(
      msg.nonce,
      performance.now() + SEEN_TTL_MS
    );

    // Never overwrite an existing ball.
    if (balls.has(msg.ballId)) {
      post(MSG.ACK, {
        to: msg.from,
        nonce: msg.nonce,
        ballId: msg.ballId
      });

      return;
    }

    const currentBounds = getWindowBounds();

    const radius = clamp(
      Number(msg.radius) || BALL_RADIUS,
      6,
      40
    );

    const localX = clamp(
      msg.screenX - currentBounds.x,
      radius,
      currentBounds.width - radius
    );

    const localY = clamp(
      msg.screenY - currentBounds.y,
      radius,
      currentBounds.height - radius
    );

    const ball = {
      id: msg.ballId,
      nonce: msg.nonce,

      x: localX,
      y: localY,

      vx: clamp(
        msg.vx,
        -MAX_SPEED,
        MAX_SPEED
      ),

      vy: clamp(
        msg.vy,
        -MAX_SPEED,
        MAX_SPEED
      ),

      radius,
      trail: []
    };

    balls.set(ball.id, ball);

    flash(`Received ${shorten(ball.id)}`);

    post(MSG.ACK, {
      to: msg.from,
      nonce: msg.nonce,
      ballId: ball.id
    });

    updateHud();
  }

  // ============================================================
  // SEND HANDOFF
  // ============================================================

  function attemptHandoff(
    side,
    targetId,
    ball,
    nextX,
    nextY
  ) {
    if (destroyed || pendingHandoffs.has(ball.id)) {
      return;
    }

    const nonce = makeId();
    const r = ball.radius;

    const anchorX =
      side === 'right'
        ? bounds.width - r - 0.5
        : side === 'left'
          ? r + 0.5
          : clamp(
              nextX,
              r,
              Math.max(r, bounds.width - r)
            );

    const anchorY =
      side === 'bottom'
        ? bounds.height - r - 0.5
        : side === 'top'
          ? r + 0.5
          : clamp(
              nextY,
              r,
              Math.max(r, bounds.height - r)
            );

    // Lock this ball before sending the message.
    pendingHandoffs.set(ball.id, {
      nonce,
      to: targetId,
      side,
      ballId: ball.id,

      vx: ball.vx,
      vy: ball.vy,

      radius: ball.radius,

      anchorX,
      anchorY,

      startedAt: performance.now()
    });

    ball.x = anchorX;
    ball.y = anchorY;
    ball.nonce = nonce;
    ball.trail.length = 0;

    if (drag && drag.ballId === ball.id) {
      drag = null;
    }

    post(MSG.HANDOFF, {
      to: targetId,
      nonce,
      ballId: ball.id,
      side,

      screenX: bounds.x + nextX,
      screenY: bounds.y + nextY,

      vx: ball.vx,
      vy: ball.vy,
      radius: ball.radius
    });

    flash(`Sending ${shorten(ball.id)}`);

    updateHud();
  }

  // ============================================================
  // HANDOFF TIMEOUT RECOVERY
  // ============================================================

  function resolveHandoffTimeout(ballId) {
    const lock = pendingHandoffs.get(ballId);

    if (!lock) return;

    pendingHandoffs.delete(ballId);

    post(MSG.CANCEL, {
      to: lock.to,
      nonce: lock.nonce,
      ballId
    });

    let ball = balls.get(ballId);

    if (!ball) {
      ball = {
        id: ballId,
        nonce: null,
        trail: []
      };

      balls.set(ballId, ball);
    }

    ball.radius = lock.radius;

    ball.x = clamp(
      lock.side === 'right'
        ? bounds.width - lock.radius - 1
        : lock.side === 'left'
          ? lock.radius + 1
          : lock.anchorX,
      lock.radius,
      Math.max(
        lock.radius,
        bounds.width - lock.radius
      )
    );

    ball.y = clamp(
      lock.side === 'bottom'
        ? bounds.height - lock.radius - 1
        : lock.side === 'top'
          ? lock.radius + 1
          : lock.anchorY,
      lock.radius,
      Math.max(
        lock.radius,
        bounds.height - lock.radius
      )
    );

    ball.vx =
      lock.side === 'left' || lock.side === 'right'
        ? -lock.vx
        : lock.vx;

    ball.vy =
      lock.side === 'top' || lock.side === 'bottom'
        ? -lock.vy
        : lock.vy;

    ball.nonce = null;
    ball.trail.length = 0;

    flash('Peer timed out — wall restored');

    updateHud();
  }

  // ============================================================
  // BALL PHYSICS
  // ============================================================

  function stepBall(ball, dt) {
    const r = ball.radius;

    ball.vy = clamp(
      ball.vy + GRAVITY * dt,
      -MAX_SPEED,
      MAX_SPEED
    );

    let nextX = ball.x + ball.vx * dt;
    let nextY = ball.y + ball.vy * dt;

    const rightLimit = bounds.width - r;
    const leftLimit = r;

    const bottomLimit = bounds.height - r;
    const topLimit = r;

    // RIGHT EDGE
    if (ball.vx > 0 && nextX > rightLimit) {
      if (portals.right) {
        if (nextX >= bounds.width) {
          attemptHandoff(
            'right',
            portals.right,
            ball,
            nextX,
            nextY
          );

          return;
        }
      } else {
        nextX = clamp(
          rightLimit - (nextX - rightLimit),
          leftLimit,
          rightLimit
        );

        ball.vx = -ball.vx;
      }
    }

    // LEFT EDGE
    else if (ball.vx < 0 && nextX < leftLimit) {
      if (portals.left) {
        if (nextX <= 0) {
          attemptHandoff(
            'left',
            portals.left,
            ball,
            nextX,
            nextY
          );

          return;
        }
      } else {
        nextX = clamp(
          leftLimit + (leftLimit - nextX),
          leftLimit,
          rightLimit
        );

        ball.vx = -ball.vx;
      }
    }

    // BOTTOM EDGE
    if (ball.vy > 0 && nextY > bottomLimit) {
      if (portals.bottom) {
        if (nextY >= bounds.height) {
          attemptHandoff(
            'bottom',
            portals.bottom,
            ball,
            nextX,
            nextY
          );

          return;
        }
      } else {
        nextY = clamp(
          bottomLimit - (nextY - bottomLimit),
          topLimit,
          bottomLimit
        );

        ball.vy = -ball.vy;
      }
    }

    // TOP EDGE
    else if (ball.vy < 0 && nextY < topLimit) {
      if (portals.top) {
        if (nextY <= 0) {
          attemptHandoff(
            'top',
            portals.top,
            ball,
            nextX,
            nextY
          );

          return;
        }
      } else {
        nextY = clamp(
          topLimit + (topLimit - nextY),
          topLimit,
          bottomLimit
        );

        ball.vy = -ball.vy;
      }
    }

    ball.x = nextX;
    ball.y = nextY;
  }

  // ============================================================
  // SPAWN BALL
  // ============================================================

  function spawnBall(
    x,
    y,
    vx = DEFAULT_VX,
    vy = DEFAULT_VY
  ) {
    if (destroyed) return null;

    let ballId = `${shortId}-${makeId()}`;

    while (balls.has(ballId)) {
      ballId = `${shortId}-${makeId()}`;
    }

    const ball = {
      id: ballId,
      nonce: null,

      x: clamp(
        x,
        BALL_RADIUS,
        Math.max(
          BALL_RADIUS,
          bounds.width - BALL_RADIUS
        )
      ),

      y: clamp(
        y,
        BALL_RADIUS,
        Math.max(
          BALL_RADIUS,
          bounds.height - BALL_RADIUS
        )
      ),

      vx: clamp(vx, -MAX_SPEED, MAX_SPEED),
      vy: clamp(vy, -MAX_SPEED, MAX_SPEED),

      radius: BALL_RADIUS,
      trail: []
    };

    balls.set(ball.id, ball);

    flash('Ball spawned');

    updateHud();

    return ball;
  }

  function onSpawnClick() {
    if (destroyed) return;

    spawnBall(
      bounds.width / 2,
      bounds.height / 2
    );
  }

  // ============================================================
  // CANVAS RESIZE
  // ============================================================

  function resizeCanvas() {
    if (destroyed) return;

    const dpr = Math.min(
      window.devicePixelRatio || 1,
      2
    );

    canvas.width = Math.round(
      window.innerWidth * dpr
    );

    canvas.height = Math.round(
      window.innerHeight * dpr
    );

    ctx.setTransform(
      dpr,
      0,
      0,
      dpr,
      0,
      0
    );

    bounds = getWindowBounds();

    for (const ball of balls.values()) {
      ball.x = clamp(
        ball.x,
        ball.radius,
        Math.max(
          ball.radius,
          bounds.width - ball.radius
        )
      );

      ball.y = clamp(
        ball.y,
        ball.radius,
        Math.max(
          ball.radius,
          bounds.height - ball.radius
        )
      );
    }

    post(MSG.BOUNDS);

    recomputePortals();
    updateHud();
  }

  // ============================================================
  // RENDERING: GRID
  // ============================================================

  function drawGrid(w, h) {
    ctx.save();

    ctx.strokeStyle = 'rgba(120, 160, 240, 0.055)';
    ctx.lineWidth = 1;

    ctx.beginPath();

    for (let x = 48; x < w; x += 48) {
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, h);
    }

    for (let y = 48; y < h; y += 48) {
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(w, y + 0.5);
    }

    ctx.stroke();

    ctx.restore();
  }

  // ============================================================
  // RENDERING: PORTAL GUIDES
  // ============================================================

  function drawPortalGuides(w, h, now) {
    const pulse =
      0.55 + 0.45 * Math.sin(now / 420);

    if (portals.left) {
      const gradient = ctx.createLinearGradient(
        0,
        0,
        110,
        0
      );

      gradient.addColorStop(
        0,
        `rgba(86, 230, 255, ${0.16 + pulse * 0.12})`
      );

      gradient.addColorStop(
        1,
        'rgba(86, 230, 255, 0)'
      );

      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, 110, h);

      drawEdgeLabel(
        'IN  ←',
        18,
        h / 2,
        '#56e6ff'
      );
    }

    if (portals.right) {
      const gradient = ctx.createLinearGradient(
        w,
        0,
        w - 110,
        0
      );

      gradient.addColorStop(
        0,
        `rgba(154, 124, 255, ${0.16 + pulse * 0.12})`
      );

      gradient.addColorStop(
        1,
        'rgba(154, 124, 255, 0)'
      );

      ctx.fillStyle = gradient;
      ctx.fillRect(w - 110, 0, 110, h);

      drawEdgeLabel(
        '→  OUT',
        w - 18,
        h / 2,
        '#9a7cff'
      );
    }

    if (portals.top) {
      const gradient = ctx.createLinearGradient(
        0,
        0,
        0,
        110
      );

      gradient.addColorStop(
        0,
        `rgba(82, 240, 168, ${0.16 + pulse * 0.12})`
      );

      gradient.addColorStop(
        1,
        'rgba(82, 240, 168, 0)'
      );

      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, w, 110);

      drawHorizontalEdgeLabel(
        '↑  OUT',
        w / 2,
        20,
        '#52f0a8'
      );
    }

    if (portals.bottom) {
      const gradient = ctx.createLinearGradient(
        0,
        h,
        0,
        h - 110
      );

      gradient.addColorStop(
        0,
        `rgba(255, 198, 109, ${0.16 + pulse * 0.12})`
      );

      gradient.addColorStop(
        1,
        'rgba(255, 198, 109, 0)'
      );

      ctx.fillStyle = gradient;
      ctx.fillRect(0, h - 110, w, 110);

      drawHorizontalEdgeLabel(
        'IN  ↓',
        w / 2,
        h - 20,
        '#ffc66d'
      );
    }
  }

  // ============================================================
  // RENDERING: EDGE LABELS
  // ============================================================

  function drawEdgeLabel(text, x, y, color) {
    ctx.save();

    ctx.translate(x, y);
    ctx.rotate(-Math.PI / 2);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    ctx.fillStyle = color;
    ctx.globalAlpha = 0.55;

    ctx.font =
      '10px ui-monospace, Menlo, Consolas, monospace';

    ctx.fillText(text, 0, 0);

    ctx.restore();
  }

  function drawHorizontalEdgeLabel(
    text,
    x,
    y,
    color
  ) {
    ctx.save();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    ctx.fillStyle = color;
    ctx.globalAlpha = 0.55;

    ctx.font =
      '10px ui-monospace, Menlo, Consolas, monospace';

    ctx.fillText(text, x, y);

    ctx.restore();
  }

  // ============================================================
  // RENDERING: TRAILS
  // ============================================================

  function drawTrail(ball, now) {
    ctx.save();

    ctx.globalCompositeOperation = 'lighter';

    for (const point of ball.trail) {
      const age =
        (now - point.t) / TRAIL_TTL_MS;

      if (age < 0 || age > 1) continue;

      ctx.globalAlpha = (1 - age) * 0.32;
      ctx.fillStyle = '#7fdcff';

      ctx.beginPath();

      ctx.arc(
        point.x,
        point.y,
        ball.radius *
          (0.35 + (1 - age) * 0.65),
        0,
        Math.PI * 2
      );

      ctx.fill();
    }

    ctx.restore();
  }

  // ============================================================
  // RENDERING: BALLS
  // ============================================================

  function drawBall(ball, now) {
    const {
      x,
      y,
      radius
    } = ball;

    ctx.save();

    ctx.globalCompositeOperation = 'lighter';

    const halo = ctx.createRadialGradient(
      x,
      y,
      0,
      x,
      y,
      radius * 4
    );

    halo.addColorStop(
      0,
      'rgba(86, 230, 255, 0.34)'
    );

    halo.addColorStop(
      1,
      'rgba(86, 230, 255, 0)'
    );

    ctx.fillStyle = halo;

    ctx.beginPath();

    ctx.arc(
      x,
      y,
      radius * 4,
      0,
      Math.PI * 2
    );

    ctx.fill();

    ctx.restore();

    const body = ctx.createRadialGradient(
      x - radius * 0.35,
      y - radius * 0.4,
      1,
      x,
      y,
      radius
    );

    body.addColorStop(0, '#ffffff');
    body.addColorStop(0.35, '#9cefff');
    body.addColorStop(1, '#2f6bff');

    ctx.fillStyle = body;

    ctx.beginPath();

    ctx.arc(
      x,
      y,
      radius,
      0,
      Math.PI * 2
    );

    ctx.fill();

    ctx.strokeStyle = 'rgba(230, 248, 255, 0.9)';
    ctx.lineWidth = 1.5;

    ctx.stroke();

    if (pendingHandoffs.has(ball.id)) {
      ctx.save();

      ctx.strokeStyle = '#ffc66d';
      ctx.lineWidth = 2;

      ctx.setLineDash([5, 6]);
      ctx.lineDashOffset = -(now / 28) % 11;

      ctx.beginPath();

      ctx.arc(
        x,
        y,
        radius + 10,
        0,
        Math.PI * 2
      );

      ctx.stroke();

      ctx.restore();
    }
  }

  // ============================================================
  // RENDERING: AIM INDICATOR
  // ============================================================

  function drawAim() {
    if (!drag) return;

    const ball = balls.get(drag.ballId);

    if (!ball) {
      drag = null;
      return;
    }

    const dx = drag.current.x - ball.x;
    const dy = drag.current.y - ball.y;

    const length = Math.hypot(dx, dy);

    if (length < 4) return;

    const angle = Math.atan2(dy, dx);
    const head = 11;

    ctx.save();

    ctx.strokeStyle = 'rgba(255, 198, 109, 0.85)';
    ctx.fillStyle = 'rgba(255, 198, 109, 0.85)';
    ctx.lineWidth = 2;

    ctx.beginPath();

    ctx.moveTo(ball.x, ball.y);
    ctx.lineTo(
      drag.current.x,
      drag.current.y
    );

    ctx.stroke();

    ctx.beginPath();

    ctx.moveTo(
      drag.current.x,
      drag.current.y
    );

    ctx.lineTo(
      drag.current.x -
        head * Math.cos(angle - 0.5),
      drag.current.y -
        head * Math.sin(angle - 0.5)
    );

    ctx.lineTo(
      drag.current.x -
        head * Math.cos(angle + 0.5),
      drag.current.y -
        head * Math.sin(angle + 0.5)
    );

    ctx.closePath();
    ctx.fill();

    ctx.restore();
  }

  // ============================================================
  // RENDERING: TOAST
  // ============================================================

  function drawToast(now, w, h) {
    if (now > toast.until) return;

    const alpha = clamp(
      (toast.until - now) / 350,
      0,
      1
    );

    ctx.save();

    ctx.globalAlpha = alpha;

    ctx.font =
      '12px ui-monospace, Menlo, Consolas, monospace';

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const width =
      ctx.measureText(toast.text).width + 26;

    ctx.fillStyle = 'rgba(10, 17, 36, 0.86)';
    ctx.strokeStyle = 'rgba(122, 162, 255, 0.3)';

    ctx.beginPath();

    ctx.roundRect(
      w / 2 - width / 2,
      h - 76,
      width,
      28,
      8
    );

    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#e8eeff';

    ctx.fillText(
      toast.text,
      w / 2,
      h - 62
    );

    ctx.restore();
  }

  // ============================================================
  // RENDERING: IDLE HINT
  // ============================================================

  function drawIdleHint(w, h, now) {
    ctx.save();

    ctx.globalAlpha =
      0.42 + 0.14 * Math.sin(now / 700);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    ctx.fillStyle = '#8fa3c8';

    ctx.font =
      '13px ui-monospace, Menlo, Consolas, monospace';

    ctx.fillText(
      'CLICK TO SPAWN · DRAG TO FLICK',
      w / 2,
      h / 2 + 42
    );

    ctx.restore();
  }

  // ============================================================
  // MAIN RENDER
  // ============================================================

  function render(now) {
    const w = bounds.width;
    const h = bounds.height;

    const background = ctx.createLinearGradient(
      0,
      0,
      w,
      h
    );

    background.addColorStop(0, '#080d1d');
    background.addColorStop(1, '#050813');

    ctx.fillStyle = background;
    ctx.fillRect(0, 0, w, h);

    drawGrid(w, h);
    drawPortalGuides(w, h, now);

    for (const ball of balls.values()) {
      drawTrail(ball, now);
    }

    for (const ball of balls.values()) {
      drawBall(ball, now);
    }

    drawAim();

    if (balls.size === 0) {
      drawIdleHint(w, h, now);
    }

    drawToast(now, w, h);
  }

  // ============================================================
  // HUD
  // ============================================================

  function updateHud() {
    const fresh = getFreshPeers();

    const connected = fresh.length > 0;

    const activeSides = [
      'left',
      'right',
      'top',
      'bottom'
    ].filter((side) => Boolean(portals[side]));

    const portalActive = activeSides.length > 0;

    const count = balls.size;
    const transit = pendingHandoffs.size;

    ui.statusDot.className =
      `dot${
        portalActive
          ? ' portal'
          : connected
            ? ' connected'
            : ''
      }`;

    ui.statusText.textContent = portalActive
      ? `Portal ready · ${
          activeSides
            .map((side) => side.toUpperCase())
            .join(' + ')
        }`
      : connected
        ? `${
            fresh.length
          } peer${
            fresh.length === 1 ? '' : 's'
          } · align windows edge-to-edge`
        : 'Searching for peer…';

    ui.windowId.textContent = shortId;

    ui.ballState.textContent =
      `${count} BALL${count === 1 ? '' : 'S'}` +
      `${transit ? ` · ${transit} TRANSIT` : ''}`;

    ui.geometry.textContent =
      `${bounds.width}×${bounds.height} ` +
      `@ screen (${bounds.x}, ${bounds.y}) ` +
      `· ±${EDGE_TOLERANCE_PX}px edge tolerance`;

    ui.edgeLeft.classList.toggle(
      'active',
      Boolean(portals.left)
    );

    ui.edgeRight.classList.toggle(
      'active',
      Boolean(portals.right)
    );

    ui.edgeTop.classList.toggle(
      'active',
      Boolean(portals.top)
    );

    ui.edgeBottom.classList.toggle(
      'active',
      Boolean(portals.bottom)
    );

    ui.edgeLeft.classList.toggle(
      'streaming',
      isStreaming('left')
    );

    ui.edgeRight.classList.toggle(
      'streaming',
      isStreaming('right')
    );

    ui.edgeTop.classList.toggle(
      'streaming',
      isStreaming('top')
    );

    ui.edgeBottom.classList.toggle(
      'streaming',
      isStreaming('bottom')
    );
  }

  // ============================================================
  // MAIN ANIMATION LOOP
  // ============================================================

  function loop(now) {
    if (destroyed) return;

    rafId = requestAnimationFrame(loop);

    const dt = clamp(
      (now - lastFrame) / 1000,
      0,
      1 / 30
    );

    lastFrame = now;

    const current = getWindowBounds();

    if (!boundsEqual(current, bounds)) {
      bounds = current;

      post(MSG.BOUNDS);
      recomputePortals();
    }

    pruneSeenHandoffs();

    // Resolve expired handoffs.
    for (const [ballId, lock] of [
      ...pendingHandoffs
    ]) {
      if (
        now - lock.startedAt >
        ACK_TIMEOUT_MS
      ) {
        resolveHandoffTimeout(ballId);
      }
    }

    // Update each independent ball.
    for (const ball of [...balls.values()]) {
      if (pendingHandoffs.has(ball.id)) {
        continue;
      }

      stepBall(ball, dt);

      ball.trail.push({
        x: ball.x,
        y: ball.y,
        t: now
      });

      if (ball.trail.length > MAX_TRAIL_POINTS) {
        ball.trail.shift();
      }
    }

    // Remove expired trail points.
    for (const ball of balls.values()) {
      for (
        let i = ball.trail.length - 1;
        i >= 0;
        i -= 1
      ) {
        if (
          now - ball.trail[i].t >
          TRAIL_TTL_MS
        ) {
          ball.trail.splice(i, 1);
        }
      }
    }

    render(now);

    if (now - lastHudUpdate > 120) {
      lastHudUpdate = now;

      recomputePortals();
      updateHud();
    }
  }

  // ============================================================
  // POINTER INPUT
  // ============================================================

  function pointFromEvent(event) {
    const rect = canvas.getBoundingClientRect();

    return {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top
    };
  }

  function onPointerDown(event) {
    if (destroyed) return;

    const point = pointFromEvent(event);

    let target = null;
    let bestDistance = Infinity;

    for (const ball of balls.values()) {
      if (pendingHandoffs.has(ball.id)) {
        continue;
      }

      const distance = Math.hypot(
        point.x - ball.x,
        point.y - ball.y
      );

      if (
        distance <= ball.radius + 12 &&
        distance < bestDistance
      ) {
        target = ball;
        bestDistance = distance;
      }
    }

    if (!target) {
      target = spawnBall(
        point.x,
        point.y,
        0,
        0
      );
    }

    if (!target) return;

    canvas.setPointerCapture(event.pointerId);

    drag = {
      pointerId: event.pointerId,
      ballId: target.id,

      start: point,
      current: point,

      startedAt: performance.now()
    };
  }

  function onPointerMove(event) {
    if (
      destroyed ||
      !drag ||
      event.pointerId !== drag.pointerId
    ) {
      return;
    }

    drag.current = pointFromEvent(event);
  }

  function onPointerUp(event) {
    if (
      destroyed ||
      !drag ||
      event.pointerId !== drag.pointerId
    ) {
      return;
    }

    const currentDrag = drag;

    drag = null;

    const ball = balls.get(currentDrag.ballId);

    if (
      !ball ||
      pendingHandoffs.has(ball.id)
    ) {
      return;
    }

    const dx =
      currentDrag.current.x -
      currentDrag.start.x;

    const dy =
      currentDrag.current.y -
      currentDrag.start.y;

    const length = Math.hypot(dx, dy);

    const elapsed = Math.max(
      (performance.now() -
        currentDrag.startedAt) / 1000,
      0.016
    );

    if (length < 8) {
      if (
        ball.vx === 0 &&
        ball.vy === 0
      ) {
        ball.vx = DEFAULT_VX;
        ball.vy = DEFAULT_VY;
      }

      return;
    }

    const speed = clamp(
      length / elapsed,
      MIN_FLICK_SPEED,
      MAX_SPEED
    );

    ball.vx = (dx / length) * speed;
    ball.vy = (dy / length) * speed;

    flash(
      `Launched ${shorten(ball.id)} at ${Math.round(speed)} px/s`
    );
  }

  function onPointerCancel(event) {
    if (
      drag &&
      event.pointerId === drag.pointerId
    ) {
      drag = null;
    }
  }

  // ============================================================
  // KEYBOARD INPUT
  // ============================================================

  function onKeyDown(event) {
    if (destroyed) return;

    if (
      event.code !== 'Space' &&
      String(event.key).toLowerCase() !== 'r'
    ) {
      return;
    }

    if (
      event.code === 'Space' &&
      document.activeElement === ui.spawn
    ) {
      return;
    }

    event.preventDefault();

    spawnBall(
      bounds.width / 2,
      bounds.height / 2
    );
  }

  // ============================================================
  // DEBUG API
  // ============================================================

  const debugApi = {
    snapshot() {
      return {
        id,

        bounds: {
          ...bounds
        },

        portals: {
          ...portals
        },

        balls: [
          ...balls.values()
        ].map((ball) => ({
          id: ball.id,
          x: ball.x,
          y: ball.y,
          vx: ball.vx,
          vy: ball.vy,
          radius: ball.radius,
          nonce: ball.nonce
        })),

        pending: [
          ...pendingHandoffs.values()
        ].map((lock) => ({
          ballId: lock.ballId,
          nonce: lock.nonce,
          side: lock.side,
          to: lock.to
        }))
      };
    },

    setVelocity(ballId, vx, vy) {
      const ball = balls.get(ballId);

      if (
        destroyed ||
        !ball ||
        pendingHandoffs.has(ballId)
      ) {
        return false;
      }

      ball.vx = clamp(
        Number(vx) || 0,
        -MAX_SPEED,
        MAX_SPEED
      );

      ball.vy = clamp(
        Number(vy) || 0,
        -MAX_SPEED,
        MAX_SPEED
      );

      ball.trail.length = 0;

      return true;
    }
  };

  window.PortalTabDebug = debugApi;

  // ============================================================
  // CLEAN TEARDOWN
  // ============================================================

  function teardown() {
    if (destroyed) return;

    // Prevent any new application activity.
    destroyed = true;

    // Notify other windows before closing the channel.
    post(MSG.BYE);

    // Stop heartbeat.
    if (heartbeatId) {
      clearInterval(heartbeatId);
      heartbeatId = 0;
    }

    // Stop animation loop.
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }

    // Remove canvas listeners.
    canvas.removeEventListener(
      'pointerdown',
      onPointerDown
    );

    canvas.removeEventListener(
      'pointermove',
      onPointerMove
    );

    canvas.removeEventListener(
      'pointerup',
      onPointerUp
    );

    canvas.removeEventListener(
      'pointercancel',
      onPointerCancel
    );

    // Remove window listeners.
    window.removeEventListener(
      'resize',
      resizeCanvas
    );

    window.removeEventListener(
      'keydown',
      onKeyDown
    );

    window.removeEventListener(
      'beforeunload',
      teardown
    );

    window.removeEventListener(
      'pagehide',
      teardown
    );

    // Remove spawn button listener.
    ui.spawn.removeEventListener(
      'click',
      onSpawnClick
    );

    // Clear application state.
    balls.clear();
    pendingHandoffs.clear();
    seenHandoffs.clear();
    peers.clear();
    lastHelloAck.clear();

    portals = {
      left: null,
      right: null,
      top: null,
      bottom: null
    };

    drag = null;

    // Close BroadcastChannel.
    if (channel) {
      channel.onmessage = null;
      channel.close();
      channel = null;
    }

    // Remove only our own debug API.
    if (window.PortalTabDebug === debugApi) {
      delete window.PortalTabDebug;
    }
  }

  // ============================================================
  // INITIALIZATION
  // ============================================================

  if ('BroadcastChannel' in window) {
    try {
      channel = new BroadcastChannel(CHANNEL_NAME);
      channel.onmessage = handleMessage;
    } catch (error) {
      channel = null;
      console.error(
        'PortalTab: BroadcastChannel initialization failed.',
        error
      );
    }
  }

  // Register canvas listeners.
  canvas.addEventListener(
    'pointerdown',
    onPointerDown
  );

  canvas.addEventListener(
    'pointermove',
    onPointerMove
  );

  canvas.addEventListener(
    'pointerup',
    onPointerUp
  );

  canvas.addEventListener(
    'pointercancel',
    onPointerCancel
  );

  // Register window listeners.
  window.addEventListener(
    'resize',
    resizeCanvas
  );

  window.addEventListener(
    'keydown',
    onKeyDown
  );

  window.addEventListener(
    'beforeunload',
    teardown
  );

  window.addEventListener(
    'pagehide',
    teardown
  );

  // Register named spawn listener.
  ui.spawn.addEventListener(
    'click',
    onSpawnClick
  );

  // Initialize canvas and application.
  resizeCanvas();

  spawnBall(
    bounds.width / 2,
    bounds.height / 2
  );

  post(MSG.HELLO);

  // Start heartbeat.
  heartbeatId = setInterval(() => {
    if (destroyed) return;

    bounds = getWindowBounds();

    post(MSG.HEARTBEAT);

    pruneSeenHandoffs();
    recomputePortals();
    updateHud();
  }, HEARTBEAT_MS);

  // Start animation.
  rafId = requestAnimationFrame(loop);

})();
