
const WebSocket = require("ws");
const crypto = require("crypto");

const PORT = process.env.PORT || 3000;
const wss = new WebSocket.Server({ port: PORT });

const parties = new Map();
const matches = new Map();
const quickQueue = [];
const quick1Queue = [];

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
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(data));
  }
}

function uniqueCode() {
  let code;
  do {
    code = randCode();
  } while (matches.has(code) || parties.has(code));
  return code;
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

function makeMatch(code, mode, isPrivate) {
  return {
    code,
    mode,
    maxPlayers: mode === "1v1" ? 2 : 4,
    players: new Map(),
    ball: makeBall(),
    ownerId: null,
    score: { blue: 0, red: 0 },
    lastGoal: 0,
    startedAt: null,
    ended: false,
    isPrivate,
    partyCodes: new Set()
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

  for (const member of party.players.values()) {
    send(member.ws, data);
  }
}

function createPlayer(ws, name, team, index) {
  return {
    id: makeId(),
    ws,
    partyCode: ws.partyCode || null,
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
    p.tackleHit = false;

    p.dribbleRequested = false;
    p.dribbleUntil = 0;
    p.dribbleCooldownUntil = 0;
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
    maxPlayers: match.maxPlayers,
    mode: match.mode,
    started: match.startedAt !== null,
    timeLeft: match.startedAt === null
      ? 120
      : Math.max(
          0,
          Math.ceil((MATCH_LENGTH - (now - match.startedAt)) / 1000)
        )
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

function addPlayerToMatch(match, ws, name, team, index) {
  const player = createPlayer(ws, name, team, index);

  match.players.set(player.id, player);

  ws.matchId = match.code;
  ws.playerId = player.id;

  send(ws, {
    type: "matchJoined",
    id: player.id,
    team,
    code: match.code,
    mode: match.mode,
    maxPlayers: match.maxPlayers,
    privateMatch: match.isPrivate
  });
}

function addPartyToMatch(match, party, team) {
  let index = 0;

  for (const member of party.players.values()) {
    addPlayerToMatch(match, member.ws, member.name, team, index++);
  }

  party.matchId = match.code;
  match.partyCodes.add(party.code);
}

function startMatch(match) {
  if (
    match.players.size !== match.maxPlayers ||
    match.startedAt !== null
  ) {
    return;
  }

  match.startedAt = Date.now();
  match.score = { blue: 0, red: 0 };

  resetAfterGoal(match);

  console.log(`${match.mode} MATCH STARTED:`, match.code);

  broadcastState(match);
}

function createParty(ws, name) {
  if (ws.partyCode) {
    throw new Error("You are already in a party.");
  }

  if (ws.matchId) {
    throw new Error("You are already in a match.");
  }

  const code = uniqueCode();
  const party = makeParty(code);

  party.players.set(ws, {
    ws,
    name: String(name || "Player").slice(0, 16)
  });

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
  if (ws.partyCode || ws.matchId) {
    throw new Error("Leave your current party or match first.");
  }

  const party = parties.get(String(code || "").toUpperCase());

  if (!party) {
    throw new Error("Party not found. Check the code.");
  }

  if (party.players.size >= 2) {
    throw new Error("That party is full.");
  }

  if (party.queued || party.matchId) {
    throw new Error("That party is already playing or searching.");
  }

  party.players.set(ws, {
    ws,
    name: String(name || "Player").slice(0, 16)
  });

  ws.partyCode = party.code;

  const leader = [...party.players.keys()][0];

  for (const member of party.players.values()) {
    send(member.ws, {
      type: "partyJoined",
      partyCode: party.code,
      partyCount: 2,
      leader: member.ws === leader
    });
  }

  sendPartyUpdate(party);

  console.log("PLAYER JOINED PARTY:", party.code);
}

function getFullParty(ws) {
  if (!ws.partyCode) {
    throw new Error("Create or join a party first.");
  }

  const party = parties.get(ws.partyCode);

  if (!party || party.players.size !== 2) {
    throw new Error("Your party needs two players first.");
  }

  if (party.matchId) {
    throw new Error("Your party is already in a match.");
  }

  return party;
}

function removeFromQueue(party) {
  const index = quickQueue.indexOf(party);

  if (index !== -1) {
    quickQueue.splice(index, 1);
  }

  party.queued = false;
}

function quickMatch(ws) {
  const party = getFullParty(ws);

  if (party.queued) {
    throw new Error("Your party is already searching.");
  }

  const index = quickQueue.findIndex(
    p => p !== party &&
      p.queued &&
      p.players.size === 2 &&
      !p.matchId
  );

  if (index === -1) {
    party.queued = true;
    quickQueue.push(party);

    sendPartyUpdate(party);

    for (const member of party.players.values()) {
      send(member.ws, {
        type: "searching",
        message: "Searching for another two-player party..."
      });
    }

    return;
  }

  const other = quickQueue.splice(index, 1)[0];

  other.queued = false;
  party.queued = false;

  const match = makeMatch(uniqueCode(), "2v2", false);

  matches.set(match.code, match);

  addPartyToMatch(match, other, "blue");
  addPartyToMatch(match, party, "red");

  startMatch(match);
}

// QUICK 1V1 MATCHMAKING
function quick1Match(ws, name) {
  if (ws.partyCode) {
    throw new Error("Leave your party before using Quick 1v1.");
  }

  if (ws.matchId) {
    throw new Error("You are already in a match.");
  }

  // Remove disconnected or invalid waiting players.
  for (let i = quick1Queue.length - 1; i >= 0; i--) {
    const entry = quick1Queue[i];
    const waitingMatch = entry.match;

    if (
      !entry.ws ||
      entry.ws.readyState !== WebSocket.OPEN ||
      !waitingMatch ||
      waitingMatch.ended ||
      waitingMatch.startedAt !== null ||
      waitingMatch.players.size !== 1
    ) {
      quick1Queue.splice(i, 1);
    }
  }

  // Find the first valid waiting opponent.
  const opponentIndex = quick1Queue.findIndex(entry =>
    entry.ws !== ws &&
    entry.ws.readyState === WebSocket.OPEN &&
    entry.match &&
    !entry.match.ended &&
    entry.match.startedAt === null &&
    entry.match.players.size === 1
  );

  // No opponent: create one waiting match.
  if (opponentIndex === -1) {
    const match = makeMatch(uniqueCode(), "1v1", false);

    matches.set(match.code, match);

    addPlayerToMatch(match, ws, name, "blue", 0);

    quick1Queue.push({
      ws,
      name: String(name || "Player").slice(0, 16),
      match
    });

    send(ws, {
      type: "searching",
      message: "Searching for another player for Quick 1v1..."
    });

    broadcastState(match);

    console.log("QUICK 1V1 WAITING:", match.code);
    return;
  }

  // Remove the waiting opponent from the queue.
  const opponent = quick1Queue.splice(opponentIndex, 1)[0];
  const match = opponent.match;

  // Verify the match is still available.
  if (
    !match ||
    match.ended ||
    match.startedAt !== null ||
    match.players.size !== 1
  ) {
    return quick1Match(ws, name);
  }

  // Add the joining player to the SAME match.
  addPlayerToMatch(match, ws, name, "red", 0);

  console.log("QUICK 1V1 PLAYER JOINED:", match.code);

  // Start only when both players are present.
  startMatch(match);
}

function createPrivate2v2(ws) {
  const party = getFullParty(ws);
  const match = makeMatch(uniqueCode(), "2v2", true);

  matches.set(match.code, match);

  addPartyToMatch(match, party, "blue");

  for (const member of party.players.values()) {
    send(member.ws, {
      type: "privateCreated",
      mode: "2v2",
      code: match.code
    });
  }

  broadcastState(match);
}

function joinPrivate2v2(ws, code) {
  const party = getFullParty(ws);
  const match = matches.get(String(code || "").toUpperCase());

  if (
    !match ||
    !match.isPrivate ||
    match.mode !== "2v2" ||
    (match.startedAt !== null && match.players.size === 4)
  ) {
    throw new Error("Private 2v2 room not found or already full.");
  }

  if (match.players.size !== 2) {
    throw new Error("That private 2v2 room is not waiting for a party.");
  }

  if (match.partyCodes.has(party.code)) {
    throw new Error("Your party created this room already.");
  }

  addPartyToMatch(match, party, "red");

  startMatch(match);
}

function createPrivate1v1(ws, name) {
  if (ws.matchId || ws.partyCode) {
    throw new Error("Leave your current party or match first.");
  }

  const match = makeMatch(uniqueCode(), "1v1", true);

  matches.set(match.code, match);

  addPlayerToMatch(match, ws, name, "blue", 0);

  send(ws, {
    type: "privateCreated",
    mode: "1v1",
    code: match.code
  });

  broadcastState(match);
}

function joinPrivate1v1(ws, code, name) {
  if (ws.matchId || ws.partyCode) {
    throw new Error("Leave your current party or match before joining a private 1v1.");
  }

  const match = matches.get(String(code || "").toUpperCase());

  if (
    !match ||
    !match.isPrivate ||
    match.mode !== "1v1" ||
    match.players.size !== 1 ||
    match.startedAt !== null
  ) {
    throw new Error("Private 1v1 room not found or already full.");
  }

  addPlayerToMatch(match, ws, name, "red", 0);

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

function tick() {
  const now = Date.now();

  for (const match of matches.values()) {
    if (match.players.size === 0 || match.ended) {
      continue;
    }

    if (match.startedAt === null) {
      broadcastState(match);
      continue;
    }

    if (now - match.startedAt >= MATCH_LENGTH) {
      endMatch(match);
      continue;
    }

    // PLAYER MOVEMENT AND ACTIONS
    for (const p of match.players.values()) {
      const carrying = match.ownerId === p.id;

      if (
        p.dribbleRequested &&
        carrying &&
        now >= p.dribbleCooldownUntil
      ) {
        p.dribbleUntil = now + DRIBBLE_DURATION;
        p.dribbleCooldownUntil = now + DRIBBLE_COOLDOWN;
      }

      p.dribbleRequested = false;

      if (
        p.slideRequested &&
        !carrying &&
        now >= p.slideCooldownUntil
      ) {
        p.slideUntil = now + 450;
        p.slideCooldownUntil = now + 1300;
        p.tackleHit = false;
      }

      p.slideRequested = false;

      const dx = Number(p.dx) || 0;
      const dy = Number(p.dy) || 0;
      const mag = Math.hypot(dx, dy);

      if (mag > 0.05) {
        p.facingX = dx / mag;
        p.facingY = dy / mag;
      }

      const speed = now < p.slideUntil ? 7 : PLAYER_SPEED;

      if (mag > 0.05) {
        p.x += (dx / mag) * speed;
        p.y += (dy / mag) * speed;
      }

      p.x = Math.max(60, Math.min(WIDTH - 60, p.x));
      p.y = Math.max(60, Math.min(HEIGHT - 60, p.y));
    }

    // SLIDE TACKLES
    for (const p of match.players.values()) {
      if (
        now >= p.slideUntil ||
        p.tackleHit ||
        match.ownerId === p.id
      ) {
        continue;
      }

      for (const opponent of match.players.values()) {
        if (opponent.team === p.team) continue;

        if (
          Math.hypot(opponent.x - p.x, opponent.y - p.y) < 58 &&
          match.ownerId === opponent.id
        ) {
          if (now < opponent.dribbleUntil) continue;

          match.ownerId = p.id;
          p.tackleHit = true;
          break;
        }
      }

      if (
        !match.ownerId &&
        Math.hypot(match.ball.x - p.x, match.ball.y - p.y) < 48
      ) {
        match.ownerId = p.id;
        p.tackleHit = true;
      }
    }

    // POSSESSION AND SHOOTING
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

    // LOOSE BALL PICKUP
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
        ) {
          continue;
        }

        if (distance < 34) {
          match.ownerId = p.id;
          match.ball.lastKickerId = null;
          break;
        }
      }
    }

    // BALL PHYSICS AND GOALS
    if (!match.ownerId) {
      match.ball.x += match.ball.vx;
      match.ball.y += match.ball.vy;

      match.ball.vx *= 0.985;
      match.ball.vy *= 0.985;

      if (match.ball.y < 48 || match.ball.y > HEIGHT - 48) {
        match.ball.y = Math.max(
          48,
          Math.min(HEIGHT - 48, match.ball.y)
        );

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
          match.ball.x = Math.max(
            45,
            Math.min(WIDTH - 45, match.ball.x)
          );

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

function cleanupMatch(match, reason) {
  if (!match) return;

  for (const p of match.players.values()) {
    p.ws.matchId = null;
    p.ws.playerId = null;

    send(p.ws, {
      type: "matchCancelled",
      message: reason || "The match ended because a player disconnected."
    });
  }

  for (const code of match.partyCodes) {
    const party = parties.get(code);

    if (party) {
      party.matchId = null;
    }
  }

  for (let i = quick1Queue.length - 1; i >= 0; i--) {
    if (quick1Queue[i].match === match) {
      quick1Queue.splice(i, 1);
    }
  }

  matches.delete(match.code);
}

setInterval(tick, 1000 / 30);

wss.on("connection", ws => {
  console.log("PLAYER CONNECTED");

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
      } else if (m.type === "quick1") {
        quick1Match(ws, m.name);
      } else if (m.type === "privateCreate") {
        createPrivate2v2(ws);
      } else if (m.type === "privateJoin") {
        joinPrivate2v2(ws, m.code);
      } else if (m.type === "private1Create") {
        createPrivate1v1(ws, m.name);
      } else if (m.type === "private1Join") {
        joinPrivate1v1(ws, m.code, m.name);
      } else if (m.type === "input" && ws.matchId) {
        const match = matches.get(ws.matchId);
        const p = match && match.players.get(ws.playerId);

        if (
          p &&
          !match.ended &&
          match.startedAt !== null
        ) {
          p.dx = Math.max(
            -1,
            Math.min(1, Number(m.dx) || 0)
          );

          p.dy = Math.max(
            -1,
            Math.min(1, Number(m.dy) || 0)
          );

          if (m.kick) {
            p.kick = true;
          }

          if (m.slide && match.ownerId !== p.id) {
            p.slideRequested = true;
          }

          if (m.dribble) {
            p.dribbleRequested = true;
          }
        }
      }
    } catch (e) {
      send(ws, {
        type: "error",
        message: e.message || "Something went wrong."
      });
    }
  });

  ws.on("close", () => {
    console.log("PLAYER DISCONNECTED");

    for (let i = quick1Queue.length - 1; i >= 0; i--) {
      if (quick1Queue[i].ws === ws) {
        quick1Queue.splice(i, 1);
      }
    }

    if (ws.matchId) {
      const match = matches.get(ws.matchId);

      if (match) {
        cleanupMatch(
          match,
          "A player disconnected. The match was closed."
        );
      }
    }

    if (ws.partyCode) {
      const party = parties.get(ws.partyCode);

      if (party) {
        removeFromQueue(party);
        party.players.delete(ws);

        if (party.players.size === 0) {
          parties.delete(party.code);
        } else {
          party.matchId = null;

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
        }
      }
    }

    for (let i = quickQueue.length - 1; i >= 0; i--) {
      if (
        !quickQueue[i].players.size ||
        !quickQueue[i].queued
      ) {
        quickQueue.splice(i, 1);
      }
    }
  });
});

console.log(
  "Online Soccer 1v1 / 2v2 server listening on port " + PORT
);
