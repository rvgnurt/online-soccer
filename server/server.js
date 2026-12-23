
const WebSocket = require("ws");
const crypto = require("crypto");

const PORT = process.env.PORT || 3000;
const wss = new WebSocket.Server({ port: PORT });

const rooms = new Map();

const WIDTH = 1100;
const HEIGHT = 650;
const PLAYER_SPEED = 4.0;
const MATCH_LENGTH = 120000; // 2 minutes

const randCode = () =>
  crypto.randomBytes(3).toString("hex").toUpperCase();

function makeRoom(code) {
  return {
    code,
    players: new Map(),
    ball: { x: WIDTH / 2, y: HEIGHT / 2, vx: 0, vy: 0 },
    score: { blue: 0, red: 0 },
    lastGoal: 0,
    startedAt: null,
    ended: false
  };
}

function send(ws, obj) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(obj));
  }
}

function broadcast(room, obj) {
  for (const p of room.players.values()) send(p.ws, obj);
}

function snapshot(room) {
  const players = {};

  for (const p of room.players.values()) {
    players[p.id] = {
      id: p.id,
      name: p.name,
      team: p.team,
      x: p.x,
      y: p.y
    };
  }

  return {
    players,
    ball: room.ball,
    score: room.score,
    timeLeft: room.startedAt === null
      ? 120
      : Math.max(0, Math.ceil((MATCH_LENGTH - (Date.now() - room.startedAt)) / 1000))
  };
}

function join(ws, mode, requestedCode, name) {
  let room, code = requestedCode;

  if (mode === "quick") {
    room = [...rooms.values()].find(
      r => r.players.size < 2 && !r.ended
    );

    if (!room) {
      code = randCode();
      room = makeRoom(code);
      rooms.set(code, room);
    }
  } else if (mode === "create") {
    code = randCode();
    room = makeRoom(code);
    rooms.set(code, room);
  } else {
    room = rooms.get(code);

    if (!room) throw Error("Room not found. Check the code.");
    if (room.players.size >= 2) throw Error("That room is full.");
  }

  if (room.players.size >= 2) throw Error("That match is full.");
  if (room.ended) throw Error("That match has ended.");

  const id = crypto.randomUUID();
  const team = room.players.size === 0 ? "blue" : "red";

  const p = {
    id,
    ws,
    name: String(name || "Player").slice(0, 16),
    team,
    x: team === "blue" ? WIDTH * 0.28 : WIDTH * 0.72,
    y: HEIGHT / 2,
    dx: 0,
    dy: 0,
    kick: false
  };

  room.players.set(id, p);

  if (room.players.size === 2) {
    room.startedAt = Date.now();
  }

  ws.room = code;
  ws.playerId = id;

  send(ws, { type: "joined", id, code, team });
  broadcast(room, { type: "state", state: snapshot(room) });
}

function resetAfterGoal(room) {
  room.ball = {
    x: WIDTH / 2,
    y: HEIGHT / 2,
    vx: 0,
    vy: 0
  };

  for (const p of room.players.values()) {
    p.x = p.team === "blue" ? WIDTH * 0.28 : WIDTH * 0.72;
    p.y = HEIGHT / 2;
  }
}

function endMatch(room) {
  if (room.ended) return;

  room.ended = true;

  let message = "IT'S A DRAW!";

  if (room.score.blue > room.score.red) {
    message = "BLUE WINS!";
  } else if (room.score.red > room.score.blue) {
    message = "RED WINS!";
  }

  broadcast(room, {
    type: "ended",
    message,
    score: room.score
  });
}

function tick() {
  for (const room of rooms.values()) {
    if (room.players.size === 0 || room.ended) continue;

    // Wait for both players before starting the clock.
    if (room.players.size < 2) continue;

    // End after 2 minutes.
    if (Date.now() - room.startedAt >= MATCH_LENGTH) {
      endMatch(room);
      continue;
    }

    for (const p of room.players.values()) {
      const mag = Math.hypot(p.dx, p.dy) || 1;

      p.x += p.dx / mag * PLAYER_SPEED;
      p.y += p.dy / mag * PLAYER_SPEED;

      p.x = Math.max(60, Math.min(WIDTH - 60, p.x));
      p.y = Math.max(60, Math.min(HEIGHT - 60, p.y));

      if (p.kick) {
        const b = room.ball;
        const dist = Math.hypot(b.x - p.x, b.y - p.y);

        if (dist < 62) {
          let dx = b.x - p.x;
          let dy = b.y - p.y;
          let m = Math.hypot(dx, dy) || 1;

          b.vx = dx / m * 11 + p.dx * 2;
          b.vy = dy / m * 11 + p.dy * 2;
        }

        p.kick = false;
      }
    }

    const b = room.ball;

    b.x += b.vx;
    b.y += b.vy;

    b.vx *= 0.985;
    b.vy *= 0.985;

    if (b.y < 48 || b.y > HEIGHT - 48) {
      b.y = Math.max(48, Math.min(HEIGHT - 48, b.y));
      b.vy *= -0.8;
    }

    if (b.x < 34 || b.x > WIDTH - 34) {
      if (b.y > HEIGHT / 2 - 58 && b.y < HEIGHT / 2 + 58) {
        if (Date.now() - room.lastGoal > 1200) {
          const side = b.x < WIDTH / 2 ? "red" : "blue";

          room.score[side]++;
          room.lastGoal = Date.now();

          resetAfterGoal(room);
        }
      } else {
        b.x = Math.max(45, Math.min(WIDTH - 45, b.x));
        b.vx *= -0.8;
      }
    }

    broadcast(room, {
      type: "state",
      state: snapshot(room)
    });
  }
}

setInterval(tick, 1000 / 30);

wss.on("connection", ws => {
  ws.on("message", raw => {
    let m;

    try {
      m = JSON.parse(raw.toString());
    } catch {
      return;
    }

    try {
      if (
        m.type === "quick" ||
        m.type === "create" ||
        m.type === "join"
      ) {
        join(ws, m.type, m.code, String(m.name || "Player"));
      } else if (m.type === "input" && ws.room) {
        const r = rooms.get(ws.room);
        const p = r && r.players.get(ws.playerId);

        if (p && !r.ended) {
          p.dx = Math.max(-1, Math.min(1, Number(m.dx) || 0));
          p.dy = Math.max(-1, Math.min(1, Number(m.dy) || 0));
          p.kick = !!m.kick;
        }
      }
    } catch (e) {
      send(ws, { type: "error", message: e.message });
    }
  });

  ws.on("close", () => {
    if (!ws.room) return;

    const r = rooms.get(ws.room);
    if (!r) return;

    r.players.delete(ws.playerId);

    broadcast(r, {
      type: "state",
      state: snapshot(r)
    });

    if (r.players.size === 0) {
      rooms.delete(r.code);
    }
  });
});

console.log("Online Soccer server listening on port " + PORT);
