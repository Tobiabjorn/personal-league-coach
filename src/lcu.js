// LCU (League Client Update) API: read-only access to the locally running
// League client — used for champ-select data, which the Web API can't see.
// Discovery: the client's UX process carries its port + auth token on the
// command line. Auth: HTTP basic ("riot" + token) over the client's
// self-signed TLS cert on 127.0.0.1.
import https from "node:https";
import { execFile } from "node:child_process";

let cached = null; // { port, token, at }

function discoverClient() {
  return new Promise((resolve) => {
    execFile(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        "Get-CimInstance Win32_Process -Filter \"Name='LeagueClientUx.exe'\" | Select-Object -ExpandProperty CommandLine",
      ],
      { timeout: 10000 },
      (err, stdout) => {
        if (err || !stdout) return resolve(null);
        const port = stdout.match(/--app-port=(\d+)/)?.[1];
        const token = stdout.match(/--remoting-auth-token=([\w-]+)/)?.[1];
        resolve(port && token ? { port: Number(port), token } : null);
      }
    );
  });
}

async function getClient() {
  if (cached && Date.now() - cached.at < 30000) return cached;
  const found = await discoverClient();
  cached = found ? { ...found, at: Date.now() } : null;
  return cached;
}

function lcuGet(client, path) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: "127.0.0.1",
        port: client.port,
        path,
        method: "GET",
        rejectUnauthorized: false, // the client uses a self-signed cert
        headers: {
          Authorization: "Basic " + Buffer.from(`riot:${client.token}`).toString("base64"),
        },
      },
      (res) => {
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () => {
          if (res.statusCode === 404) return resolve(null);
          if (res.statusCode >= 400) return reject(new Error(`LCU returned ${res.statusCode}`));
          try {
            resolve(body ? JSON.parse(body) : null);
          } catch (e) {
            reject(e);
          }
        });
      }
    );
    req.on("error", reject);
    req.end();
  });
}

// Returns { status: "client_not_running" | "not_in_champselect" } or a
// simplified draft state with champion ids (0 = not yet picked/hidden).
export async function getChampSelect() {
  const client = await getClient();
  if (!client) return { status: "client_not_running" };

  let session;
  try {
    session = await lcuGet(client, "/lol-champ-select/v1/session");
  } catch {
    cached = null; // stale port/token — rediscover next call
    return { status: "client_not_running" };
  }
  if (!session) return { status: "not_in_champselect" };

  const me = (session.myTeam ?? []).find((p) => p.cellId === session.localPlayerCellId);

  const allyBans = [];
  const enemyBans = [];
  for (const phase of session.actions ?? []) {
    for (const action of phase) {
      if (action.type === "ban" && action.completed && action.championId > 0) {
        (action.isAllyAction ? allyBans : enemyBans).push(action.championId);
      }
    }
  }

  return {
    status: "in_champselect",
    phase: session.timer?.phase ?? null,
    myPosition: me?.assignedPosition || null,
    myChampionId: me?.championId || me?.championPickIntent || 0,
    myTeam: (session.myTeam ?? []).map((p) => ({
      championId: p.championId || 0,
      position: p.assignedPosition || null,
      isMe: p.cellId === session.localPlayerCellId,
    })),
    enemyPicks: (session.theirTeam ?? []).map((p) => p.championId || 0).filter(Boolean),
    allyBans,
    enemyBans,
  };
}
