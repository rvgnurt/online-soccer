
const $ = id => document.getElementById(id);

const menu = $("menu");
const game = $("game");
const canvas = $("pitch");
const ctx = canvas.getContext("2d");

let socket = null;
let myId = null;
let myTeam = null;
let roomCode = "";
let partyCode = "";
let gameState = null;
let keys = {};
let kickQueued = false;
let slideQueued = false;
let dribbleQueued = false;
let timerHandle = null;

let joystickX = 0;
let joystickY = 0;
let joystickPointer = null;
let matchEnded = false;
let endTimer = null;
let inParty = false;
let inMatch = false;
let matchMode = "2v2";
let maxPlayers = 4;

const winnerOverlay = document.createElement("div");

winnerOverlay.style.cssText = `
  position:fixed;
  inset:0;
  z-index:9999;
  display:none;
  align-items:center;
  justify-content:center;
  background:rgba(0,0,0,.88);
  color:white;
  font-family:Arial,sans-serif;
  font-size:clamp(45px,12vw,110px);
  font-weight:1000;
  text-align:center;
  text-shadow:0 0 20px white,0 0 45px #00aaff;
  padding:20px;
  box-sizing:border-box;
`;

document.body.appendChild(winnerOverlay);

// Automatically create private match menu above GAME CONTROLS.
const privateMatches = document.createElement("div");

privateMatches.id = "privateMatches";

privateMatches.style.cssText = `
  margin-top:18px;
  padding:16px;
  background:#07170f;
  border:1px solid #315443;
  border-radius:10px;
`;

privateMatches.innerHTML = `
  <b style="display:block;color:#e9fff0;font-size:12px;letter-spacing:1px;margin-bottom:12px;">
    PRIVATE MATCHES
  </b>

  <div style="margin-bottom:14px;">
    <h3 style="color:#76e69b;font-size:12px;letter-spacing:1px;margin:0 0 8px;">
      PRIVATE 2V2 (PARTY REQUIRED)
    </h3>

    <button id="private2Create" class="secondary" style="width:100%;margin-bottom:8px;">
      CREATE PRIVATE 2V2
    </button>

    <input id="private2Code" maxlength="6" placeholder="PRIVATE 2V2 ROOM CODE" autocomplete="off" style="margin-bottom:8px;text-transform:uppercase;">

    <button id="private2Join" class="secondary" style="width:100%;">
      JOIN PRIVATE 2V2
    </button>
  </div>

  <div>
    <h3 style="color:#76e69b;font-size:12px;letter-spacing:1px;margin:0 0 8px;">
      PRIVATE 1V1 (NO PARTY NEEDED)
    </h3>

    <button id="private1Create" class="secondary" style="width:100%;margin-bottom:8px;">
      CREATE PRIVATE 1V1
    </button>

    <input id="private1Code" maxlength="6" placeholder="PRIVATE 1V1 ROOM CODE" autocomplete="off" style="margin-bottom:8px;text-transform:uppercase;">

    <button id="private1Join" class="secondary" style="width:100%;">
      JOIN PRIVATE 1V1
    </button>
  </div>
`;

const controlsSection = $("menu").querySelector(".controls");
$("menu").insertBefore(privateMatches, controlsSection);

const partyInfo = document.createElement("div");

partyInfo.id = "partyInfo";

partyInfo.style.cssText = `
  display:none;
  margin-top:12px;
  padding:12px;
  background:#1b3c2c;
  border:1px solid #426c52;
  border-radius:8px;
  color:#e9fff0;
  text-align:center;
  font-weight:bold;
`;

$("menu").insertBefore(partyInfo, privateMatches);

function say(message) {
  if ($("message")) $("message").textContent = message;
}

function setStatus(value, good = false) {
  $("connection").textContent = value;
  $("connection").style.color = good ? "#76e69b" : "#ffcc70";
}

function getName() {
  return $("name").value.trim().slice(0, 16) || "Player";
}

function connect() {
  if (
    socket &&
    (
      socket.readyState === WebSocket.OPEN ||
      socket.readyState === WebSocket.CONNECTING
    )
  ) {
    return true;
  }

  const url = $("server").value.trim();

  if (!url) {
    say("Enter a multiplayer server address.");
    return false;
  }

  say("Connecting...");
  setStatus("CONNECTING");

  try {
    socket = new WebSocket(url);
  } catch {
    say("That server address is invalid.");
    return false;
  }

  const current = socket;

  current.onopen = () => {
    if (socket !== current) return;

    setStatus("CONNECTED", true);
    say("Connected to server.");
  };

  current.onmessage = event => {
    if (socket !== current) return;

    let m;

    try {
      m = JSON.parse(event.data);
    } catch {
      return;
    }

    if (m.type === "partyJoined" || m.type === "partyUpdate") {
      updatePartyUI(
        m.partyCount,
        m.partyCode,
        m.queued
      );
    }

    else if (m.type === "searching") {
      say(m.message);
    }

    else if (m.type === "privateCreated") {
      const field = m.mode === "1v1"
        ? $("private1Code")
        : $("private2Code");

      if (field) field.value = m.code;

      say(`Private ${m.mode} room created! Share code: ${m.code}`);
    }

    else if (m.type === "matchJoined") {
      enterMatch(m);
    }

    else if (m.type === "state") {
      gameState = m.state;
      updatePlayerCount();
      render();
    }

    else if (m.type === "error") {
      say(m.message);
    }

    else if (m.type === "matchCancelled") {
      say(m.message);
      leaveGame(false, true);
    }

    else if (m.type === "ended") {
      showWinner(m.message);
    }
  };

  current.onerror = () => {
    if (socket !== current) return;

    say("Could not reach the server. Check the address and try again.");
    setStatus("CONNECTION ERROR");
  };

  current.onclose = () => {
    if (socket !== current) return;

    socket = null;
    setStatus("OFFLINE");

    if (inMatch) {
      leaveGame(false, false);
    } else if (inParty) {
      inParty = false;
      partyCode = "";
      partyInfo.style.display = "none";
      say("Disconnected from your party.");
    }
  };

  return true;
}

function connectThenSend(data) {
  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(data));
    return;
  }

  if (!connect()) return;

  const current = socket;

  if (current.readyState === WebSocket.OPEN) {
    current.send(JSON.stringify(data));
  } else {
    current.addEventListener("open", () => {
      if (
        socket === current &&
        current.readyState === WebSocket.OPEN
      ) {
        current.send(JSON.stringify(data));
      }
    }, { once: true });
  }
}

function sendMessage(data) {
  if (!socket || socket.readyState !== WebSocket.OPEN) {
    say("Connect to the server first.");
    return false;
  }

  socket.send(JSON.stringify(data));
  return true;
}

function updatePartyUI(count, code, queued = false) {
  inParty = true;
  partyCode = code || partyCode;

  partyInfo.style.display = "block";

  partyInfo.textContent =
    `YOUR PARTY • CODE: ${partyCode} • ${count}/2 PLAYERS`;

  $("create").disabled = true;
  $("join").disabled = true;

  $("quick").disabled = count !== 2;
  $("private2Create").disabled = count !== 2;
  $("private2Join").disabled = count !== 2;

  if (queued) {
    say("Searching for another two-player party...");
  } else if (count === 1) {
    say(`Waiting for your teammate. Share party code: ${partyCode}`);
  } else {
    say("Party ready! Choose Quick 2v2 or Private 2v2.");
  }
}

function enterMatch(m) {
  myId = m.id;
  myTeam = m.team;
  roomCode = m.code;
  matchMode = m.mode || "2v2";
  maxPlayers = m.maxPlayers || (matchMode === "1v1" ? 2 : 4);
  inMatch = true;
  matchEnded = false;

  menu.classList.add("hidden");
  game.classList.remove("hidden");

  $("roomLabel").textContent =
    `ROOM ${roomCode} • 1/${maxPlayers}`;

  $("teamLabel").textContent =
    `You are ${myTeam.toUpperCase()} • ${matchMode.toUpperCase()}`;

  $("teamLabel").style.color =
    myTeam === "blue" ? "#70baff" : "#ff8585";

  $("clock").textContent = "02:00";

  if (timerHandle) clearInterval(timerHandle);

  timerHandle = setInterval(() => {
    if (!gameState || typeof gameState.timeLeft !== "number") return;

    const seconds = gameState.timeLeft;

    $("clock").textContent =
      `${String(Math.floor(seconds / 60)).padStart(2, "0")}:` +
      `${String(seconds % 60).padStart(2, "0")}`;
  }, 250);

  say(
    matchMode === "1v1"
      ? "Waiting for your opponent..."
      : "Waiting for all four players..."
  );
}

function updatePlayerCount() {
  if (!gameState || !gameState.players) return;

  const count = Object.keys(gameState.players).length;

  maxPlayers = gameState.maxPlayers || maxPlayers;

  $("roomLabel").textContent =
    `ROOM ${roomCode} • ${count}/${maxPlayers}`;

  if (!gameState.started) {
    say(`Waiting for players... ${count}/${maxPlayers}`);
  } else {
    say(`${matchMode.toUpperCase()} MATCH IN PROGRESS!`);
  }
}

function showWinner(message) {
  if (matchEnded) return;

  matchEnded = true;

  if (timerHandle) {
    clearInterval(timerHandle);
    timerHandle = null;
  }

  winnerOverlay.textContent = message;
  winnerOverlay.style.display = "flex";

  endTimer = setTimeout(() => {
    winnerOverlay.style.display = "none";
    leaveGame(true, false);
  }, 5000);
}

// MENU BUTTONS

$("create").textContent = "CREATE PARTY";
$("join").textContent = "JOIN PARTY";
$("quick").textContent = "QUICK 2V2";

$("create").onclick = () => {
  connectThenSend({
    type: "createParty",
    name: getName()
  });
};

$("join").onclick = () => {
  const code = $("room").value.trim().toUpperCase();

  if (code.length < 4) {
    say("Enter your friend's party code.");
    return;
  }

  connectThenSend({
    type: "joinParty",
    code,
    name: getName()
  });
};

$("quick").onclick = () => {
  if (!inParty) {
    say("Create or join a party first.");
    return;
  }

  if ($("quick").disabled) {
    say("Your party needs two players.");
    return;
  }

  sendMessage({ type: "quick" });
};

$("private2Create").onclick = () => {
  if (!inParty) {
    say("Create or join a party first for Private 2v2.");
    return;
  }

  if ($("private2Create").disabled) {
    say("Your party needs two players first.");
    return;
  }

  sendMessage({ type: "privateCreate" });
};

$("private2Join").onclick = () => {
  const code = $("private2Code").value.trim().toUpperCase();

  if (!inParty) {
    say("Create or join a party first for Private 2v2.");
    return;
  }

  if (code.length < 4) {
    say("Enter the Private 2v2 room code.");
    return;
  }

  sendMessage({
    type: "privateJoin",
    code
  });
};

$("private1Create").onclick = () => {
  connectThenSend({
    type: "private1Create",
    name: getName()
  });
};

$("private1Join").onclick = () => {
  const code = $("private1Code").value.trim().toUpperCase();

  if (code.length < 4) {
    say("Enter the Private 1v1 room code.");
    return;
  }

  connectThenSend({
    type: "private1Join",
    code,
    name: getName()
  });
};

// LEAVE MATCH

$("leave").onclick = () => leaveGame(true, false);

function leaveGame(closeSocket = true, keepParty = false) {
  if (endTimer) {
    clearTimeout(endTimer);
    endTimer = null;
  }

  if (timerHandle) {
    clearInterval(timerHandle);
    timerHandle = null;
  }

  if (closeSocket && socket) {
    const old = socket;
    socket = null;
    old.close();
  } else if (!keepParty) {
    socket = null;
  }

  gameState = null;
  myId = null;
  myTeam = null;
  roomCode = "";
  inMatch = false;
  matchEnded = false;

  joystickX = 0;
  joystickY = 0;
  kickQueued = false;
  slideQueued = false;
  dribbleQueued = false;

  resetJoystick();

  game.classList.add("hidden");
  menu.classList.remove("hidden");

  winnerOverlay.style.display = "none";

  if (!keepParty) {
    partyCode = "";
    inParty = false;
    partyInfo.style.display = "none";
  }

  $("create").disabled = false;
  $("join").disabled = false;
  $("quick").disabled = false;

  $("private2Create").disabled = false;
  $("private2Join").disabled = false;

  $("clock").textContent = "02:00";

  if (closeSocket) setStatus("OFFLINE");

  if (!keepParty) {
    say("Connect to play online.");
  }
}

// COMPUTER CONTROLS

window.addEventListener("keydown", e => {
  if ([
    "ArrowUp",
    "ArrowDown",
    "ArrowLeft",
    "ArrowRight",
    " ",
    "Shift"
  ].includes(e.key)) {
    e.preventDefault();
  }

  keys[e.key.toLowerCase()] = true;

  if (e.code === "Space" && !e.repeat) {
    kickQueued = true;
  }

  if (e.key === "Shift" && !e.repeat) {
    slideQueued = true;
  }

  if (e.key.toLowerCase() === "e" && !e.repeat) {
    dribbleQueued = true;
  }
});

window.addEventListener("keyup", e => {
  keys[e.key.toLowerCase()] = false;
});

// MOBILE JOYSTICK

const joystick = $("joystick");
const stick = $("stick");

function resetJoystick() {
  joystickX = 0;
  joystickY = 0;
  joystickPointer = null;

  if (stick) {
    stick.style.left = "50%";
    stick.style.top = "50%";
  }
}

function moveJoystick(e) {
  if (!joystick || !stick) return;

  const rect = joystick.getBoundingClientRect();

  let dx = e.clientX - (rect.left + rect.width / 2);
  let dy = e.clientY - (rect.top + rect.height / 2);

  const max = rect.width * 0.32;
  const distance = Math.hypot(dx, dy);

  if (distance > max) {
    dx = dx / distance * max;
    dy = dy / distance * max;
  }

  joystickX = dx / max;
  joystickY = dy / max;

  stick.style.left = `calc(50% + ${dx}px)`;
  stick.style.top = `calc(50% + ${dy}px)`;
}

if (joystick) {
  joystick.addEventListener("pointerdown", e => {
    e.preventDefault();

    if (joystickPointer !== null) return;

    joystickPointer = e.pointerId;

    try {
      joystick.setPointerCapture(e.pointerId);
    } catch {}

    moveJoystick(e);
  });

  window.addEventListener("pointermove", e => {
    if (e.pointerId === joystickPointer) {
      e.preventDefault();
      moveJoystick(e);
    }
  }, { passive: false });

  window.addEventListener("pointerup", e => {
    if (e.pointerId === joystickPointer) resetJoystick();
  });

  window.addEventListener("pointercancel", e => {
    if (e.pointerId === joystickPointer) resetJoystick();
  });
}

function bindActionButton(id, action) {
  const button = $(id);

  if (button) {
    button.addEventListener("pointerdown", e => {
      e.preventDefault();
      action();
    });
  }
}

bindActionButton("mobileKick", () => {
  kickQueued = true;
});

bindActionButton("mobileSlide", () => {
  slideQueued = true;
});

bindActionButton("mobileDribble", () => {
  dribbleQueued = true;
});

// SEND PLAYER INPUT

setInterval(() => {
  if (
    !socket ||
    socket.readyState !== WebSocket.OPEN ||
    !inMatch ||
    game.classList.contains("hidden") ||
    matchEnded
  ) {
    return;
  }

  const kx =
    (keys.d || keys.arrowright ? 1 : 0) -
    (keys.a || keys.arrowleft ? 1 : 0);

  const ky =
    (keys.s || keys.arrowdown ? 1 : 0) -
    (keys.w || keys.arrowup ? 1 : 0);

  socket.send(JSON.stringify({
    type: "input",
    dx: kx || joystickX,
    dy: ky || joystickY,
    kick: kickQueued,
    slide: slideQueued,
    dribble: dribbleQueued
  }));

  kickQueued = false;
  slideQueued = false;
  dribbleQueued = false;
}, 50);

// DRAW THE GAME

function render() {
  if (!gameState) return;

  $("blueScore").textContent = gameState.score.blue;
  $("redScore").textContent = gameState.score.red;

  const w = canvas.width;
  const h = canvas.height;

  ctx.clearRect(0, 0, w, h);

  for (let i = 0; i < 10; i++) {
    ctx.fillStyle = i % 2 ? "#267f47" : "#2c884d";
    ctx.fillRect(i * w / 10, 0, w / 10, h);
  }

  ctx.strokeStyle = "#e5f2df";
  ctx.lineWidth = 4;
  ctx.strokeRect(35, 35, w - 70, h - 70);

  ctx.beginPath();
  ctx.moveTo(w / 2, 35);
  ctx.lineTo(w / 2, h - 35);
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(w / 2, h / 2, 85, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeRect(35, h / 2 - 125, 125, 250);
  ctx.strokeRect(w - 160, h / 2 - 125, 125, 250);

  ctx.strokeRect(35, h / 2 - 65, 48, 130);
  ctx.strokeRect(w - 83, h / 2 - 65, 48, 130);

  ctx.fillStyle = "#eaf5e8";
  ctx.fillRect(0, h / 2 - 58, 36, 116);
  ctx.fillRect(w - 36, h / 2 - 58, 36, 116);

  for (const p of Object.values(gameState.players)) {
    ctx.beginPath();

    ctx.fillStyle =
      p.team === "blue" ? "#69b8ff" : "#ff7777";

    ctx.arc(p.x, p.y, 17, 0, Math.PI * 2);
    ctx.fill();

    ctx.lineWidth = 3;
    ctx.strokeStyle = "#fff";
    ctx.stroke();

    if (p.sliding) {
      ctx.beginPath();
      ctx.strokeStyle = "#ffd166";
      ctx.lineWidth = 7;
      ctx.arc(p.x, p.y, 29, 0, Math.PI * 2);
      ctx.stroke();
    }

    if (p.dribbling) {
      ctx.beginPath();
      ctx.strokeStyle = "#36d9ff";
      ctx.lineWidth = 5;
      ctx.arc(p.x, p.y, 35, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.fillStyle = "#07170f";
    ctx.font = "bold 11px Arial";
    ctx.textAlign = "center";

    ctx.fillText(
      (p.name || "Player").slice(0, 10),
      p.x,
      p.y - 25
    );

    if (p.id === myId) {
      ctx.beginPath();
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 2;
      ctx.arc(p.x, p.y, 23, 0, Math.PI * 2);
      ctx.stroke();
    }

    if (gameState.ownerId === p.id) {
      ctx.fillStyle = "#ffe66d";
      ctx.font = "bold 12px Arial";
      ctx.fillText("BALL", p.x, p.y + 39);
    }
  }

  const b = gameState.ball;

  ctx.beginPath();
  ctx.fillStyle = "#fff";
  ctx.arc(b.x, b.y, 11, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = "#17251c";
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.beginPath();
  ctx.fillStyle = "#17251c";
  ctx.arc(b.x, b.y, 4, 0, Math.PI * 2);
  ctx.fill();
}
