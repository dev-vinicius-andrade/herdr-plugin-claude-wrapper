// Registers the children declared by config-server. Reads the inventory JSON on
// stdin (piped in by entrypoint-envmgr.sh), waits for each child's herdr session
// socket to appear on the shared child_sock volume, and writes registered.json.
// Run as a SCRIPT FILE (node register-children.js) so stdin carries the data,
// not the program.
const fs = require("fs");

const SESSIONS_BASE = "/root/.config/herdr/sessions";
const STATE_DIR = process.env.HERDR_PLUGIN_STATE_DIR || "/root/state";
const OUT = `${STATE_DIR}/registered.json`;
const DEADLINE_MS = 30000;

function sleep(ms) {
  const b = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(b, 0, 0, ms);
}

let input = "";
process.stdin.on("data", d => (input += d));
process.stdin.on("end", () => {
  let inv;
  try {
    inv = JSON.parse(input);
  } catch (e) {
    console.error("register: inventory is not valid JSON:", e.message);
    process.exit(1);
  }
  const children = inv.children || [];
  if (!children.length) {
    console.error("register: inventory declares no children");
    process.exit(1);
  }

  const registered = [];
  const deadline = Date.now() + DEADLINE_MS;
  for (const c of children) {
    const sock = `${SESSIONS_BASE}/${c.session}/herdr.sock`;
    let ok = false;
    while (Date.now() < deadline) {
      try {
        if (fs.statSync(sock).isSocket()) { ok = true; break; }
      } catch {}
      sleep(250);
    }
    if (!ok) {
      console.error(`register: child '${c.name}' session '${c.session}' socket never appeared (${sock})`);
      process.exit(1);
    }
    console.log(`register: registered child machine '${c.name}' -> session '${c.session}'`);
    registered.push({ name: c.name, session: c.session, socket: sock });
  }

  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify({
    source: "config-server",
    url: process.env.CONFIG_SERVER_URL,
    registeredAt: new Date().toISOString(),
    children: registered,
  }, null, 2));
  console.log(`register: wrote ${OUT} (${registered.length} child/children)`);
});
