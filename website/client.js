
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
let lastInputLog = 0;
let inParty = false;
let inMatch = false;

const MAX_PLAYERS = 4;

$("quick").textContent = "QUICK 2V2";
$("create").textContent = "CREATE PARTY";
$("join").textContent = "JOIN PARTY";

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

// Add private match controls
const privateCreate = document.createElement("button");
privateCreate.id = "privateCreate";
privateCreate.textContent = "CREATE PRIVATE 2V2";
privateCreate.style.cssText = `
  display:block;
  width:100%;
  margin-top:10px;
  padding:14px;
  font-size:16px;
  font-weight:bold;
  cursor:pointer;
`;
$("menu").appendChild(privateCreate);

const privateCodeInput = document.createElement("input");
privateCodeInput.id = "privateCode";
privateCodeInput.placeholder = "Private match code";
privateCodeInput.maxLength = 6;
privateCodeInput.autocomplete = "off";
privateCodeInput.style.cssText = `
  display:block;
  width:100%;
  margin-top:10px;
  padding:12px;
  box-sizing:border-box;
  text-transform:uppercase;
`;

$("menu").appendChild(privateCodeInput);

const privateJoin = document.createElement("button");
privateJoin.id = "privateJoin";
privateJoin.textContent = "JOIN PRIVATE 2V2";
privateJoin.style.cssText = `
  display:block;
  width:100%;
  margin-top:8px;
  padding:14px;
  font-size:16px;
  font-weight:bold;
  cursor:pointer;
`;
$("menu").appendChild(privateJoin);

const partyInfo = document.createElement("div");
partyInfo.id = "partyInfo";
partyInfo.style.cssText = `
  display:none;
  margin:12px 0;
  padding:14px;
  border-radius:10px;
  background:rgba(0,0,0,.35);
  color:white;
  text-align:center;
  font-weight:bold;
  line-height:1.7;
`;
$("menu").appendChild(partyInfo);

function makeMobileButton(id, label, color) {
  let button = $(id);

  if (!button) {
    button = document.createElement("button");
    button.id = id;
    button.textContent = label;
    button.style.cssText = `
      width:105px;
      height:105px;
      border-radius:50%;
      border:4px solid white;
      background:${color};
      color:white;
      font-size:18px;
      font-weight:bold;
      touch-action:none;
    `;

    const controls = $("mobileControls");
    if (controls) controls.appendChild(button);
  }

  return button;
}

const mobileSlide = makeMobileButton(
  "mobileSlide", "SLIDE", "#e58b25"
);

const mobileDribble = makeMobileButton(
  "mobileDribble", "DRIBBLE", "#2589dc"
);

function say(msg) {
  const message = $("message");
  if (message) message.textContent = msg;
}

function setStatus(text, good = false) {
  $("connection").textContent = text;
  $("connection").style.color = good ? "#76e69b" : "#ffcc70";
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
    leaveGame(true);
  }, 5000);
}

function updatePartyUI(count, code) {
  inParty = true;
  partyCode = code || partyCode;

  partyInfo.style.display = "block";
  partyInfo.innerHTML =
    "YOUR PARTY<br>" +
    "CODE: " + partyCode +
    "<br>" +
    count + "/2 PLAYERS";

  $("create").disabled = true;
  $("join").disabled = true;
  $("quick").disabled = count !== 2;
  privateCreate.disabled = count !== 2;
  privateJoin.disabled = count !== 2;

  if (count === 1) {
    say("Waiting for your teammate. Share party code: " + partyCode);
  } else {
    say("Party ready! Choose Quick 2v2 or Private 2v2.");
  }
}

function updatePlayerCount() {
  if (!gameState || !gameState.players) return;

  const count = Object.keys(gameState.players).length;

  $("roomLabel").textContent =
    "ROOM " + roomCode + " • " + count + "/4";

  if (!gameState.started) {
    say("Waiting for all four players... " + count + "/4");
  } else {
    say("2V2 MATCH IN PROGRESS!");
  }
}

function connect() {
  if (socket && socket.readyState === WebSocket.OPEN) {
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

  socket.onopen = () => {
    setStatus("CONNECTED", true);
    say("Connected to server.");
  };

  socket.onmessage = ev => {
    let m;

    try {
      m = JSON.parse(ev.data);
    } catch {
      return;
    }

    if (m.type === "partyJoined") {
      updatePartyUI(m.partyCount, m.partyCode);
    }

    else if (m.type === "partyUpdate") {
      updatePartyUI(m.partyCount, m.partyCode);

      if (m.queued) {
        say("Searching for another party...");
      }
    }

    else if (m.type === "searching") {
      say(m.message);
    }

    else if (m.type === "privateCreated") {
      privateCodeInput.value = m.code;
      say("Private match created! Share code: " + m.code);
      partyInfo.innerHTML +=
        "<br>PRIVATE MATCH CODE: " + m.code;
    }

    else if (m.type === "matchJoined") {
      myId = m.id;
      myTeam = m.team;
      roomCode = m.code;
      inMatch = true;

      menu.classList.add("hidden");
      game.classList.remove("hidden");

      $("roomLabel").textContent = "ROOM " + roomCode + " • 2/4";

      $("teamLabel").textContent =
        "You are " + m.team.toUpperCase();

      $("teamLabel").style.color =
        m.team === "blue" ? "#70baff" : "#ff8585";

      say("Waiting for the other party...");

      if (timerHandle) clearInterval(timerHandle);

      timerHandle = setInterval(() => {
        if (matchEnded) return;

        if (gameState && typeof gameState.timeLeft === "number") {
          const s = gameState.timeLeft;

          $("clock").textContent =
            String(Math.floor(s / 60)).padStart(2, "0") +
            ":" +
            String(s % 60).padStart(2, "0");
        }
      }, 500);
    }

    else if (m.type === "state") {
      gameState = m.state;
      updatePlayerCount();
      render();
    }

    else if (m.type === "error") {
      say(m.message);
    }

    else if (m.type === "ended") {
      showWinner(m.message);
    }
  };

  socket.onerror = () => {
    say("Could not reach the server. Check the address and try again.");
    setStatus("CONNECTION ERROR");
  };

  socket.onclose = () => {
    setStatus("OFFLINE");

    if (inMatch && !matchEnded) {
      leaveGame(false);
    } else if (inParty) {
      inParty = false;
      partyCode = "";
      partyInfo.style.display = "none";
      say("Disconnected from your party.");
    }
  };

  return true;
}

function sendMessage(data) {
  if (!socket || socket.readyState !== WebSocket.OPEN) {
    say("Connect to the server first.");
    return false;
  }

  socket.send(JSON.stringify(data));
  return true;
}

function connectThenSend(data) {
  if (socket && socket.readyState === WebSocket.OPEN) {
    sendMessage(data);
    return;
  }

  if (!connect()) return;

  const currentSocket = socket;

  currentSocket.addEventListener("open", () => {
    if (socket === currentSocket) {
      sendMessage(data);
    }
  }, { once: true });
}

function getName() {
  return $("name").value.trim() || "Player";
}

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
  say("Searching for another two-player party...");
};

privateCreate.onclick = () => {
  if (!inParty) {
    say("Create or join a party first.");
    return;
  }

  sendMessage({ type: "privateCreate" });
};

privateJoin.onclick = () => {
  const code = privateCodeInput.value.trim().toUpperCase();

  if (code.length < 4) {
    say("Enter the private match code.");
    return;
  }

  if (!inParty) {
    say("Create or join a party first.");
    return;
  }

  sendMessage({
    type: "privateJoin",
    code
  });

  say("Joining private match...");
};

$("leave").onclick = () => leaveGame(true);

function leaveGame(close = true) {
  if (endTimer) {
    clearTimeout(endTimer);
    endTimer = null;
  }

  if (close && socket) {
    const oldSocket = socket;
    socket = null;
    oldSocket.close();
  } else {
    socket = null;
  }

  gameState = null;
  myId = null;
  myTeam = null;
  roomCode = "";
  partyCode = "";
  inParty = false;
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
  partyInfo.style.display = "none";

  $("create").disabled = false;
  $("join").disabled = false;
  $("quick").disabled = false;
  privateCreate.disabled = false;
  privateJoin.disabled = false;

  setStatus("OFFLINE");

  if (timerHandle) {
    clearInterval(timerHandle);
    timerHandle = null;
  }

  $("clock").textContent = "02:00";
  say("");
}

window.addEventListener("keydown", e => {
  if ([
    "ArrowUp", "ArrowDown", "ArrowLeft",
    "ArrowRight", " ", "Shift"
  ].includes(e.key)) {
    e.preventDefault();
  }

  keys[e.key.toLowerCase()] = true;

  if (e.code === "Space" && !e.repeat) kickQueued = true;
  if (e.key === "Shift" && !e.repeat) slideQueued = true;
  if (e.key.toLowerCase() === "e" && !e.repeat) dribbleQueued = true;
});

window.addEventListener("keyup", e => {
  keys[e.key.toLowerCase()] = false;
});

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
  const centerX = rect.left + rect.width / 2;
  const centerY = rect.top + rect.height / 2;

  let dx = e.clientX - centerX;
  let dy = e.clientY - centerY;

  const maxDistance = rect.width * 0.32;
  const distance = Math.hypot(dx, dy);

  if (distance > maxDistance) {
    dx = dx / distance * maxDistance;
    dy = dy / distance * maxDistance;
  }

  joystickX = dx / maxDistance;
  joystickY = dy / maxDistance;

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
    if (e.pointerId !== joystickPointer) return;
    e.preventDefault();
    moveJoystick(e);
  }, { passive: false });

  window.addEventListener("pointerup", e => {
    if (e.pointerId === joystickPointer) resetJoystick();
  });

  window.addEventListener("pointercancel", e => {
    if (e.pointerId === joystickPointer) resetJoystick();
  });
}

const mobileKick = $("mobileKick");

if (mobileKick) {
  mobileKick.addEventListener("pointerdown", e => {
    e.preventDefault();
    kickQueued = true;
  });
}

mobileSlide.addEventListener("pointerdown", e => {
  e.preventDefault();
  slideQueued = true;
});

mobileDribble.addEventListener("pointerdown", e => {
  e.preventDefault();
  dribbleQueued = true;
});

setInterval(() => {
  if (
    socket &&
    socket.readyState === WebSocket.OPEN &&
    inMatch &&
    !game.classList.contains("hidden") &&
    !matchEnded
  ) {
    const keyboardDX =
      (keys.d || keys.arrowright ? 1 : 0) -
      (keys.a || keys.arrowleft ? 1 : 0);

    const keyboardDY =
      (keys.s || keys.arrowdown ? 1 : 0) -
      (keys.w || keys.arrowup ? 1 : 0);

    const dx = keyboardDX || joystickX;
    const dy = keyboardDY || joystickY;

    socket.send(JSON.stringify({
      type: "input",
      dx,
      dy,
      kick: kickQueued,
      slide: slideQueued,
      dribble: dribbleQueued
    }));

    if (Date.now() - lastInputLog > 1000) {
      console.log("CLIENT SENDING INPUT:", {
        team: myTeam,
        playerId: myId,
        dx,
        dy
      });

      lastInputLog = Date.now();
    }

    kickQueued = false;
    slideQueued = false;
    dribbleQueued = false;
  }
}, 50);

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
    ctx.fillStyle = p.team === "blue" ? "#69b8ff" : "#ff7777";
    ctx.arc(p.x, p.y, 17, 0, Math.PI * 2);
    ctx.fill();

    ctx.lineWidth = 3;
    ctx.strokeStyle = "#ffffff";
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
    ctx.fillText((p.name || "Player").slice(0, 10), p.x, p.y - 25);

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
