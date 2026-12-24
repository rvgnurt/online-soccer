
const WebSocket = require("ws");
const crypto = require("crypto");

const PORT = process.env.PORT || 3000;
const wss = new WebSocket.Server({ port: PORT });

const parties = new Map();
const matches = new Map();
const quickQueue = [];

const WIDTH = 1100;
const HEIGHT = 650;
const PLAYER_SPEED = 4;
const MATCH_LENGTH = 120000;
const KICK_PICKUP_LOCK = 350;
const DRIBBLE_DURATION = 2000;
const DRIBBLE_COOLDOWN = 5000;

const randCode = () => crypto.randomBytes(3).toString("hex").toUpperCase();
const makeId = () => crypto.randomUUID();

function send(ws, data) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(data));
  }
}

function makeBall() {
  return {
    x: WIDTH / 2,
    y: HEIGHT / 2,
    vx: 0,
    vy: 0,
    lastKickerId: null,
    pickupLockUntil: 0
  };
}

function makeParty(code) {
  return {
    code,
    players: new Map(),
    queued: false,
    matchId: null
  };
}

function makeMatch(code, isPrivate = false) {
  return {
    code,
    players: new Map(),
    ball: makeBall(),
    ownerId: null,
    score: { blue: 0, red: 0 },
    lastGoal: 0,
    startedAt: null,
    ended: false,
    isPrivate,
    waitingForParty: isPrivate
  };
}

function sendPartyUpdate(party) {
  const data = {
    type: "partyUpdate",
    partyCode: party.code,
    partyCount: party.players.size,
    maxPartyPlayers: 2,
    queued: party.queued
  };

  for (const p of party.players.values()) {
    send(p.ws, data);
  }
}

function createPlayer(ws, name, team, index) {
  return {
    id: makeId(),
    ws,
    partyCode: ws.partyCode,
    name: String(name || "Player").slice(0, 16),
    team,
    x: team === "blue" ? WIDTH * 0.28 : WIDTH * 0.72,
    y: HEIGHT * (index === 0 ? 0.4 : 0.6),
    dx: 0,
    dy: 0,
    facingX: team === "blue" ? 1 : -1,
    facingY: 0,
    kick: false,
    slideRequested: false,
    slideUntil: 0,
    slideCooldownUntil: 0,
    tackleHit: false,
    dribbleRequested: false,
    dribbleUntil: 0,
    dribbleCooldownUntil: 0
  };
}

function resetAfterGoal(match) {
  match.ball = makeBall();
  match.ownerId = null;

  let blueIndex = 0;
  let redIndex = 0;

  for (const p of match.players.values()) {
    if (p.team === "blue") {
      p.x = WIDTH * 0.28;
      p.y = HEIGHT * (blueIndex++ === 0 ? 0.4 : 0.6);
    } else {
      p.x = WIDTH * 0.72;
      p.y = HEIGHT * (redIndex++ === 0 ? 0.4 : 0.6);
    }

    p.dx = 0;
    p.dy = 0;
    p.kick = false;
    p.slideRequested = false;
    p.slideUntil = 0;
    p.slideCooldownUntil = 0;
    p.dribbleRequested = false;
    p.dribbleUntil = 0;
    p.dribbleCooldownUntil = 0;
    p.tackleHit = false;
  }
}

function snapshot(match) {
  const players = {};
  const now = Date.now();

  for (const p of match.players.values()) {
    players[p.id] = {
      id: p.id,
      name: p.name,
      team: p.team,
      x: p.x,
      y: p.y,
      sliding: now < p.slideUntil,
      dribbling: now < p.dribbleUntil
    };
  }

  return {
    players,
    ball: match.ball,
    ownerId: match.ownerId,
    score: match.score,
    playerCount: match.players.size,
    maxPlayers: 4,
    started: match.startedAt !== null,
    timeLeft: match.startedAt === null
      ? 120
      : Math.max(0, Math.ceil(
          (MATCH_LENGTH - (now - match.startedAt)) / 1000
        ))
  };
}

function broadcast(match, data) {
  for (const p of match.players.values()) {
    send(p.ws, data);
  }
}

function broadcastState(match) {
  broadcast(match, {
    type: "state",
    state: snapshot(match)
  });
}

function addPartyToMatch(match, party, team) {
  let index = 0;

  for (const member of party.players.values()) {
    const player = createPlayer(
      member.ws,
      member.name,
      team,
      index++
    );

    match.players.set(player.id, player);

    member.ws.matchId = match.code;
    member.ws.playerId = player.id;

    send(member.ws, {
      type: "matchJoined",
      id: player.id,
      team,
      code: match.code,
      privateMatch: match.isPrivate
    });
  }

  party.matchId = match.code;
}

function startMatch(match) {
  if (match.players.size !== 4) return;

  match.waitingForParty = false;
  match.startedAt = Date.now();
  match.score = { blue: 0, red: 0 };
  resetAfterGoal(match);

  console.log("2V2 MATCH STARTED:", match.code);
  broadcastState(match);
}

function createParty(ws, name) {
  if (ws.partyCode) throw Error("You are already in a party.");

  let code;
  do {
    code = randCode();
  } while (parties.has(code));

  const party = makeParty(code);
  const member = {
    ws,
    name: String(name || "Player").slice(0, 16)
  };

  party.players.set(ws, member);
  parties.set(code, party);

  ws.partyCode = code;

  send(ws, {
    type: "partyJoined",
    partyCode: code,
    partyCount: 1,
    leader: true
  });

  sendPartyUpdate(party);
  console.log("PARTY CREATED:", code);
}

function joinParty(ws, code, name) {
  if (ws.partyCode) throw Error("You are already in a party.");

  const party = parties.get(String(code || "").toUpperCase());

  if (!party) throw Error("Party not found. Check the code.");
  if (party.players.size >= 2) throw Error("That party is full.");
  if (party.queued || party.matchId) {
    throw Error("That party is already playing or searching.");
  }

  party.players.set(ws, {
    ws,
    name: String(name || "Player").slice(0, 16)
  });

  ws.partyCode = party.code;

  for (const member of party.players.values()) {
    send(member.ws, {
      type: "partyJoined",
      partyCode: party.code,
      partyCount: 2,
      leader: member.ws === [...party.players.keys()][0]
    });
  }

  sendPartyUpdate(party);
  console.log("PLAYER JOINED PARTY:", party.code);
}

function getFullParty(ws) {
  if (!ws.partyCode) throw Error("Create or join a party first.");

  const party = parties.get(ws.partyCode);

  if (!party || party.players.size !== 2) {
    throw Error("Your party needs two players first.");
  }

  if (party.matchId) throw Error("Your party is already in a match.");

  return party;
}

function quickMatch(ws) {
  const party = getFullParty(ws);

  if (party.queued) throw Error("Your party is already searching.");

  const otherIndex = quickQueue.findIndex(
    item => item !== party && item.players.size === 2 && !item.matchId
  );

  if (otherIndex === -1) {
    party.queued = true;
    quickQueue.push(party);
    sendPartyUpdate(party);

    for (const member of party.players.values()) {
      send(member.ws, {
        type: "searching",
        message: "Searching for another party..."
      });
    }

    console.log("PARTY QUEUED:", party.code);
    return;
  }

  const otherParty = quickQueue.splice(otherIndex, 1)[0];

  otherParty.queued = false;
  party.queued = false;

  const code = randCode();
  const match = makeMatch(code, false);

  matches.set(code, match);

  addPartyToMatch(match, otherParty, "blue");
  addPartyToMatch(match, party, "red");

  startMatch(match);
}

function createPrivateMatch(ws) {
  const party = getFullParty(ws);

  let code;
  do {
    code = randCode();
  } while (matches.has(code));

  const match = makeMatch(code, true);
  matches.set(code, match);

  addPartyToMatch(match, party, "blue");

  for (const member of party.players.values()) {
    send(member.ws, {
      type: "privateCreated",
      code
    });
  }

  console.log("PRIVATE MATCH CREATED:", code);
}

function joinPrivateMatch(ws, code) {
  const party = getFullParty(ws);
  const match = matches.get(String(code || "").toUpperCase());

  if (!match || !match.isPrivate || !match.waitingForParty) {
    throw Error("Private match not found or already full.");
  }

  if (match.players.size !== 2) {
    throw Error("That private match is not available.");
  }

  addPartyToMatch(match, party, "red");
  startMatch(match);
}

function endMatch(match) {
  if (match.ended) return;

  match.ended = true;

  let message = "IT'S A DRAW!";

  if (match.score.blue > match.score.red) {
    message = "BLUE WINS!";
  } else if (match.score.red > match.score.blue) {
    message = "RED WINS!";
  }

  broadcast(match, {
    type: "ended",
    message,
    score: match.score
  });
}

function removeFromQueue(party) {
  const index = quickQueue.indexOf(party);
  if (index !== -1) quickQueue.splice(index, 1);
  party.queued = false;
}

function tick() {
  const now = Date.now();

  for (const match of matches.values()) {
    if (match.players.size === 0 || match.ended) continue;

    if (match.players.size < 4 || match.startedAt === null) {
      broadcastState(match);
      continue;
    }

    if (now - match.startedAt >= MATCH_LENGTH) {
      endMatch(match);
      continue;
    }

    for (const p of match.players.values()) {
      const carryingBall = match.ownerId === p.id;

      if (
        p.dribbleRequested &&
        carryingBall &&
        now >= p.dribbleCooldownUntil
      ) {
        p.dribbleUntil = now + DRIBBLE_DURATION;
        p.dribbleCooldownUntil = now + DRIBBLE_COOLDOWN;
      }

      p.dribbleRequested = false;

      if (
        p.slideRequested &&
        !carryingBall &&
        now >= p.slideCooldownUntil
      ) {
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

    // Slide tackles
    for (const p of match.players.values()) {
      if (now >= p.slideUntil || p.tackleHit) continue;
      if (match.ownerId === p.id) continue;

      for (const opponent of match.players.values()) {
        if (opponent.team === p.team) continue;

        const distance = Math.hypot(
          opponent.x - p.x,
          opponent.y - p.y
        );

        if (distance < 58 && match.ownerId === opponent.id) {
          if (now < opponent.dribbleUntil) continue;

          match.ownerId = p.id;
          p.tackleHit = true;
          break;
        }
      }

      if (!match.ownerId) {
        const distance = Math.hypot(
          match.ball.x - p.x,
          match.ball.y - p.y
        );

        if (distance < 48) {
          match.ownerId = p.id;
          p.tackleHit = true;
        }
      }
    }

    // Possession and shooting
    if (match.ownerId) {
      const owner = match.players.get(match.ownerId);

      if (!owner) {
        match.ownerId = null;
      } else if (owner.kick) {
        match.ball.x = owner.x + owner.facingX * 27;
        match.ball.y = owner.y + owner.facingY * 27;
        match.ball.vx = owner.facingX * 14;
        match.ball.vy = owner.facingY * 14;
        match.ball.lastKickerId = owner.id;
        match.ball.pickupLockUntil = now + KICK_PICKUP_LOCK;
        match.ownerId = null;
        owner.kick = false;
        owner.dribbleUntil = 0;
      } else {
        match.ball.x = owner.x + owner.facingX * 25;
        match.ball.y = owner.y + owner.facingY * 25;
        match.ball.vx = 0;
        match.ball.vy = 0;
      }
    }

    // Loose ball pickup
    if (!match.ownerId) {
      for (const p of match.players.values()) {
        const distance = Math.hypot(
          match.ball.x - p.x,
          match.ball.y - p.y
        );

        if (p.kick && distance < 65) {
          match.ball.vx = p.facingX * 14;
          match.ball.vy = p.facingY * 14;
          match.ball.lastKickerId = p.id;
          match.ball.pickupLockUntil = now + KICK_PICKUP_LOCK;
          p.kick = false;
          break;
        }

        if (
          p.id === match.ball.lastKickerId &&
          now < match.ball.pickupLockUntil
        ) continue;

        if (distance < 34) {
          match.ownerId = p.id;
          match.ball.lastKickerId = null;
          break;
        }
      }
    }

    // Ball physics and goals
    if (!match.ownerId) {
      match.ball.x += match.ball.vx;
      match.ball.y += match.ball.vy;
      match.ball.vx *= 0.985;
      match.ball.vy *= 0.985;

      if (match.ball.y < 48 || match.ball.y > HEIGHT - 48) {
        match.ball.y = Math.max(48, Math.min(HEIGHT - 48, match.ball.y));
        match.ball.vy *= -0.8;
      }

      if (match.ball.x < 34 || match.ball.x > WIDTH - 34) {
        if (
          match.ball.y > HEIGHT / 2 - 58 &&
          match.ball.y < HEIGHT / 2 + 58
        ) {
          if (now - match.lastGoal > 1200) {
            const side = match.ball.x < WIDTH / 2 ? "red" : "blue";
            match.score[side]++;
            match.lastGoal = now;
            resetAfterGoal(match);
          }
        } else {
          match.ball.x = Math.max(45, Math.min(WIDTH - 45, match.ball.x));
          match.ball.vx *= -0.8;
        }
      }
    }

    for (const p of match.players.values()) {
      p.kick = false;
    }

    broadcastState(match);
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
      if (m.type === "createParty") {
        createParty(ws, m.name);
      } else if (m.type === "joinParty") {
        joinParty(ws, m.code, m.name);
      } else if (m.type === "quick") {
        quickMatch(ws);
      } else if (m.type === "privateCreate") {
        createPrivateMatch(ws);
      } else if (m.type === "privateJoin") {
        joinPrivateMatch(ws, m.code);
      } else if (m.type === "input" && ws.matchId) {
        const match = matches.get(ws.matchId);
        const p = match && match.players.get(ws.playerId);

        if (p && !match.ended && match.startedAt !== null) {
          p.dx = Math.max(-1, Math.min(1, Number(m.dx) || 0));
          p.dy = Math.max(-1, Math.min(1, Number(m.dy) || 0));

          if (m.kick) p.kick = true;
          if (m.slide && match.ownerId !== p.id) p.slideRequested = true;
          if (m.dribble) p.dribbleRequested = true;
        }
      }
    } catch (e) {
      send(ws, { type: "error", message: e.message });
    }
  });

  ws.on("close", () => {
    // Remove player from matchmaking queue or party
    if (ws.partyCode) {
      const party = parties.get(ws.partyCode);

      if (party) {
        removeFromQueue(party);
        party.players.delete(ws);

        for (const member of party.players.values()) {
          send(member.ws, {
            type: "partyUpdate",
            partyCode: party.code,
            partyCount: party.players.size,
            maxPartyPlayers: 2,
            queued: false
          });
          send(member.ws, {
            type: "error",
            message: "Your teammate disconnected. Invite another player."
          });
        }

        if (party.matchId) {
          const match = matches.get(party.matchId);

          if (match) {
            match.players.delete(ws.playerId);
            if (match.ownerId === ws.playerId) match.ownerId = null;

            match.startedAt = null;
            match.ended = false;
            match.score = { blue: 0, red: 0 };
            resetAfterGoal(match);

            broadcast(match, {
              type: "error",
              message: "A player disconnected. The match has been paused."
            });
            broadcastState(match);

            if (match.players.size === 0) {
              matches.delete(match.code);
            }
          }
        }

        if (party.players.size === 0) {
          parties.delete(party.code);
        } else {
          party.matchId = null;
        }
      }
    }
  });
});

console.log("Online Soccer party 2v2 server listening on port " + PORT);
