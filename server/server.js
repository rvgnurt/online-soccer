
const WebSocket = require("ws");
const crypto = require("crypto");

const PORT = process.env.PORT || 3000;
const wss = new WebSocket.Server({ port: PORT });

const rooms = new Map();
const connections = new Map();

const WIDTH = 1100;
const HEIGHT = 650;
const PLAYER_SPEED = 4;
const MATCH_LENGTH = 120000;

const randCode = () =>
  crypto.randomBytes(3).toString("hex").toUpperCase();

function makeRoom(code) {
  return {
    code,
    players: new Map(),
    ball: { x: WIDTH / 2, y: HEIGHT / 2, vx: 0, vy: 0 },
    ownerId: null,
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
  for (const p of room.players.values()) {
    send(p.ws, obj);
  }
}

function snapshot(room) {
  const players = {};

  for (const p of room.players.values()) {
    players[p.id] = {
      id: p.id,
      name: p.name,
      team: p.team,
      x: p.x,
      y: p.y,
      sliding: Date.now() < p.slideUntil
    };
  }

  return {
    players,
    ball: { ...room.ball },
    ownerId: room.ownerId,
    score: { ...room.score },
    timeLeft: room.startedAt === null
      ? 120
      : Math.max(0, Math.ceil(
          (MATCH_LENGTH - (Date.now() - room.startedAt)) / 1000
        ))
  };
}

function join(ws, mode, requestedCode, name) {
  if (connections.has(ws)) {
    throw Error("You are already connected to a match.");
  }

  let room;
  let code = requestedCode;

  if (mode === "quick") {
    room = [...rooms.values()].find(
      r => r.players.size < 2 && !r.ended
    );

    if (!room) {
      code = randCode();
      room = makeRoom(code);
      rooms.set(code, room);
    } else {
      code = room.code;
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

  if (room.players.size >= 2) {
    throw Error("That match is full.");
  }

  if (room.ended) {
    throw Error("That match has ended.");
  }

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
    facingX: team === "blue" ? 1 : -1,
    facingY: 0,
    kick: false,
    slideRequested: false,
    slideUntil: 0,
    slideCooldownUntil: 0,
    tackleHit: false
  };

  room.players.set(id, p);

  connections.set(ws, {
    roomCode: code,
    playerId: id
  });

  if (room.players.size === 2) {
    room.startedAt = Date.now();
  }

  console.log("PLAYER JOINED:", team, name, code, id);

  send(ws, {
    type: "joined",
    id,
    code,
    team
  });

  broadcast(room, {
    type: "state",
    state: snapshot(room)
  });
}

function resetAfterGoal(room) {
  room.ball = {
    x: WIDTH / 2,
    y: HEIGHT / 2,
    vx: 0,
    vy: 0
  };

  room.ownerId = null;

  for (const p of room.players.values()) {
    p.x = p.team === "blue" ? WIDTH * 0.28 : WIDTH * 0.72;
    p.y = HEIGHT / 2;
    p.dx = 0;
    p.dy = 0;
    p.kick = false;
    p.slideRequested = false;
    p.slideUntil = 0;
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
  const now = Date.now();

  for (const room of rooms.values()) {
    if (room.players.size === 0 || room.ended) continue;

    if (room.players.size === 2) {
      if (room.startedAt === null) {
        room.startedAt = now;
      }

      if (now - room.startedAt >= MATCH_LENGTH) {
        endMatch(room);
        continue;
      }
    }

    // Move each player independently.
    for (const p of room.players.values()) {
      if (p.slideRequested && now >= p.slideCooldownUntil) {
        p.slideUntil = now + 450;
        p.slideCooldownUntil = now + 1300;
        p.tackleHit = false;
      }

      p.slideRequested = false;

      const mag = Math.hypot(p.dx, p.dy);

      if (mag > 0.05) {
        p.facingX = p.dx / mag;
        p.facingY = p.dy / mag;
      }

      const speed = now < p.slideUntil ? 7 : PLAYER_SPEED;

      if (mag > 0.05) {
        p.x += (p.dx / mag) * speed;
        p.y += (p.dy / mag) * speed;
      }

      p.x = Math.max(60, Math.min(WIDTH - 60, p.x));
      p.y = Math.max(60, Math.min(HEIGHT - 60, p.y));
    }

    // Slide tackles.
    for (const p of room.players.values()) {
      if (now >= p.slideUntil || p.tackleHit) continue;

      for (const opponent of room.players.values()) {
        if (opponent.team === p.team) continue;

        const distance = Math.hypot(
          opponent.x - p.x,
          opponent.y - p.y
        );

        if (distance < 58 && room.ownerId === opponent.id) {
          room.ownerId = p.id;
          p.tackleHit = true;
          break;
        }
      }

      if (!room.ownerId) {
        const distance = Math.hypot(
          room.ball.x - p.x,
          room.ball.y - p.y
        );

        if (distance < 48) {
          room.ownerId = p.id;
          p.tackleHit = true;
        }
      }
    }

    // Possession and shooting.
    if (room.ownerId) {
      const owner = room.players.get(room.ownerId);

      if (!owner) {
        room.ownerId = null;
      } else if (owner.kick) {
        room.ball.x = owner.x + owner.facingX * 27;
        room.ball.y = owner.y + owner.facingY * 27;
        room.ball.vx = owner.facingX * 14;
        room.ball.vy = owner.facingY * 14;

        room.ownerId = null;
        owner.kick = false;
      } else {
        room.ball.x = owner.x + owner.facingX * 25;
        room.ball.y = owner.y + owner.facingY * 25;
        room.ball.vx = 0;
        room.ball.vy = 0;
      }
    }

    // Loose ball physics and pickup.
    if (!room.ownerId) {
      for (const p of room.players.values()) {
        const distance = Math.hypot(
          room.ball.x - p.x,
          room.ball.y - p.y
        );

        if (p.kick && distance < 65) {
          room.ball.vx = p.facingX * 14;
          room.ball.vy = p.facingY * 14;
          p.kick = false;
          break;
        }

        if (distance < 34) {
          room.ownerId = p.id;
          break;
        }
      }
    }

    // Move ball when loose.
    if (!room.ownerId) {
      room.ball.x += room.ball.vx;
      room.ball.y += room.ball.vy;

      room.ball.vx *= 0.985;
      room.ball.vy *= 0.985;

      if (room.ball.y < 48 || room.ball.y > HEIGHT - 48) {
        room.ball.y = Math.max(48, Math.min(HEIGHT - 48, room.ball.y));
        room.ball.vy *= -0.8;
      }

      if (room.ball.x < 34 || room.ball.x > WIDTH - 34) {
        if (
          room.ball.y > HEIGHT / 2 - 58 &&
          room.ball.y < HEIGHT / 2 + 58
        ) {
          if (now - room.lastGoal > 1200) {
            const side = room.ball.x < WIDTH / 2 ? "red" : "blue";
            room.score[side]++;
            room.lastGoal = now;
            resetAfterGoal(room);
          }
        } else {
          room.ball.x = Math.max(45, Math.min(WIDTH - 45, room.ball.x));
          room.ball.vx *= -0.8;
        }
      }
    }

    for (const p of room.players.values()) {
      p.kick = false;
    }

    broadcast(room, {
      type: "state",
      state: snapshot(room)
    });
  }
}

setInterval(tick, 1000 / 30);

wss.on("connection", ws => {
  console.log("NEW CONNECTION");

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
        return;
      }

      if (m.type === "input") {
        const connection = connections.get(ws);

        if (!connection) {
          console.log("INPUT WITHOUT PLAYER CONNECTION");
          return;
        }

        const room = rooms.get(connection.roomCode);
        const p = room && room.players.get(connection.playerId);

        if (!room || !p || room.ended) {
          console.log("INPUT LOOKUP FAILED:", connection);
          return;
        }

        p.dx = Math.max(-1, Math.min(1, Number(m.dx) || 0));
        p.dy = Math.max(-1, Math.min(1, Number(m.dy) || 0));

        if (m.kick) p.kick = true;
        if (m.slide) p.slideRequested = true;

        if (p.dx !== 0 || p.dy !== 0) {
          console.log("MOVEMENT:", p.team, p.dx, p.dy);
        }
      }
    } catch (e) {
      send(ws, {
        type: "error",
        message: e.message
      });
    }
  });

  ws.on("close", () => {
    const connection = connections.get(ws);
    if (!connection) return;

    connections.delete(ws);

    const room = rooms.get(connection.roomCode);
    if (!room) return;

    room.players.delete(connection.playerId);

    console.log("PLAYER LEFT:", connection.playerId);

    if (room.ownerId === connection.playerId) {
      room.ownerId = null;
    }

    if (room.players.size < 2 && !room.ended) {
      room.startedAt = null;
      room.score = { blue: 0, red: 0 };
      room.lastGoal = 0;

      resetAfterGoal(room);

      for (const p of room.players.values()) {
        p.dx = 0;
        p.dy = 0;
        p.kick = false;
        p.slideRequested = false;
      }
    }

    broadcast(room, {
      type: "state",
      state: snapshot(room)
    });

    if (room.players.size === 0) {
      rooms.delete(room.code);
    }
  });
});

console.log("Online Soccer server listening on port " + PORT);
