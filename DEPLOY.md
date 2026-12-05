# Deploying on the Mac mini

One container (gunicorn, non-root, read-only filesystem) listening on `127.0.0.1:8080`, published to the
internet over HTTPS by **Tailscale Funnel** at `https://<machine>.<tailnet>.ts.net`. No domain is needed and no
router ports are open; players just open the link and don't need to install anything.
A launchd job polls `main` every 2 minutes and redeploys when it moves: build, then tests (inside the image
build), then a data snapshot, swap, and a healthcheck with automatic rollback.

```
~/rpgpunk/
  src/       clone of main, managed by deploy.sh (don't edit here: it is force-checked-out)
  data/      db.json, uploads/, secret_key   ->  /data in the container
  backups/   pre-deploy-* (last 10) and nightly-* (last 14)
  state/     deployed / failed commit, build.log, failed-<sha>.log
  logs/      deploy.log, backup.log
  .env       settings (chmod 600)
```

Files: [Dockerfile](Dockerfile), [deploy/compose.yaml](deploy/compose.yaml), [deploy/deploy.sh](deploy/deploy.sh),
[deploy/backup.sh](deploy/backup.sh), [deploy/install-launchd.sh](deploy/install-launchd.sh),
[deploy/env.example](deploy/env.example).

## 1. The Mac

- **System Settings → Privacy & Security:** FileVault on and the firewall on (Options → stealth mode).
- **General → Software Update → Automatic updates:** turn on "Install Security Responses and system files".
- **Energy:** prevent automatic sleeping, and turn on "Start up automatically after a power failure".
  With FileVault on, someone has to unlock the mini after a power cut; that's the trade-off for disk encryption.
  OrbStack and Tailscale start once you're logged in.
- **General → Sharing:** everything off. For remote admin, use Tailscale SSH or Screen Sharing over Tailscale.
- Install the Xcode command line tools (for git): `xcode-select --install`.
- Install **OrbStack** and turn on **Start at login** in its settings.
- Keep the install under `~/rpgpunk`, not `~/Documents` or `~/Desktop`: macOS privacy prompts would block
  the launchd jobs there.

## 2. Tailscale and the public address

1. Install Tailscale from tailscale.com/download, sign in, and turn on **Launch at login**. Then, from the
   app's menu, install the command-line tool so `tailscale` works in Terminal.
2. Go to the admin console (login.tailscale.com) and open the **DNS** tab. Check that **MagicDNS** and
   **HTTPS Certificates** are both on; Funnel needs both.
3. **Rename the machine:** open **Machines**, click **⋯** on the mini, then **Edit machine name…**. Turn off
   auto-generate and enter e.g. `rpgpunk`. Players see this name, and Funnel's certificate is recorded in
   public certificate logs, so it shouldn't contain anyone's real name.
   *Optional:* **DNS → Rename tailnet…** lets you swap the `tailXXXX` part for a generated two-word name.
4. Read back the full address with `tailscale status --json | grep -m1 '"DNSName"'` (ignore the trailing dot).

## 3. Code and settings

```bash
mkdir -p ~/rpgpunk && cd ~/rpgpunk
git clone https://github.com/AndreiGhita2002/rpgpunk.git src
cp src/deploy/env.example .env && chmod 600 .env
open -e .env     # RPGPUNK_HOME=/Users/<you>/rpgpunk, RPGPUNK_PUBLIC_URL=https://rpgpunk.<tailnet>.ts.net
```

The repo is public, so the clone needs no credentials. If you make it private later, add a **read-only deploy
key** (GitHub → Settings → Deploy keys) and switch the remote to SSH. Don't use a personal token: it can do
far more than read one repo.

## 4. Data

Copy your current `data/` folder (`db.json`, `uploads/`, `secret_key`) into `~/rpgpunk/data`, or start empty.
If you leave out `secret_key`, a new one is made and everyone has to log in again (their tokens still work).

## 5. First deploy

```bash
~/rpgpunk/src/deploy/deploy.sh --force
```

The first build takes a few minutes (npm, uv, tests). The script prints `deployed <sha>` once the container
reports healthy. Then check:

```bash
alias rpc='docker --context orbstack compose -f ~/rpgpunk/src/deploy/compose.yaml --env-file ~/rpgpunk/.env'   # add to ~/.zshrc
rpc ps                                     # app (healthy)
curl -s localhost:8080/api/health          # {"ok":true}
rpc exec app rpgpunk create-user --dm      # DM token (also: create-user, users, reissue <name>)
```

The container runs as uid 10001 and writes to the `data/` bind mount. This hasn't been tested on OrbStack. If
the first start fails with `Permission denied` on `/data`, look at `rpc logs app` and check who owns `data/`.

## 6. Go public with Funnel

```bash
tailscale funnel --bg 8080
tailscale funnel status
```

The first time, it prints a link to approve Funnel for your tailnet; open it and approve. `--bg` keeps the
setting across reboots. If you rename the machine later, run the command again so the certificate matches.
To go private again: `tailscale funnel --https=443 off` (the app keeps running locally).

Then check from your phone on **mobile data** (not your Wi-Fi):

- `https://rpgpunk.<tailnet>.ts.net` loads, and you can log in.
- **The rate limit sees real IPs.** On the phone, enter a wrong token 11 times, until it says "too many tries".
  Within a minute, try a wrong token from your laptop on Wi-Fi. If the laptop gets "unknown or revoked token",
  each player is tracked separately and you're done. If it also says "too many tries", Funnel isn't passing
  the client IP, so all players share one limit. That isn't a hole, but it needs a fix in `security.py`.

## 7. Auto-update and nightly backups

```bash
~/rpgpunk/src/deploy/install-launchd.sh
```

From now on, pushing to `main` deploys within about 2 minutes. What happens on failure:

- **The build or tests fail:** nothing changes and the old version keeps running. The commit is marked failed
  and is not retried; push a fix or run `deploy.sh --force`. The output is in `state/build.log`.
- **The new container doesn't start, or isn't healthy after 2 minutes:** the previous image is restarted
  automatically. Compose's error and the app logs are in `state/failed-<sha>.log`, and the data from just
  before the deploy is in `backups/pre-deploy-*`.
- **Something else holds the port** (another app, a container that isn't rpgpunk): the running app is left
  alone and nothing is deployed until the port is free. It is logged and notified once. Find it with
  `lsof -nP -iTCP:8080 -sTCP:LISTEN` (it says OrbStack if it's a container: then `docker ps`).
- **A stray rpgpunk container** (one started by hand with `docker run`, from an `rpgpunk` image or on
  `data/`) is stopped before the deploy, so it can't hold the port or write to `db.json` next to the app.

`deploy.sh` always talks to OrbStack's engine (`~/.orbstack/run/docker.sock`), whatever `docker context`
says. Use `--context orbstack` for docker commands by hand too, as the `rpc` alias does.

Set `NTFY_URL` in `.env` to get a phone notification for every deploy and failure (install the ntfy app and
subscribe to a long random topic name).

Restoring a backup: `rpc stop app`, move `data/` aside, `tar -xzf backups/<file> -C ~/rpgpunk`, then `rpc up -d app`.
Time Machine covers `~/rpgpunk/backups` if it's turned on. That's your off-machine copy.

## Security summary

| Layer | What protects it |
|---|---|
| Network | No router ports open: Funnel relays traffic to the mini over Tailscale. The app only listens on 127.0.0.1, so the LAN can't reach it directly. |
| Transport | HTTPS with a Let's Encrypt certificate, terminated by Tailscale on the mini. HSTS, session cookie `Secure` + `HttpOnly` + `SameSite=Lax`. |
| App | Access tokens are the only gate (Funnel has no login screen of its own), so they're random 16-character codes stored hashed. Login rate limit per client IP. CSP, `nosniff`, framing limited to the same origin. Uploaded files are served with a `sandbox` CSP, so an uploaded SVG can't run script. Socket.IO only accepts the public origin. |
| Container | Non-root user, read-only root filesystem, all capabilities dropped, `no-new-privileges`, memory/CPU/pid limits. Only `data/` is writable. |
| Supply chain | `npm ci` and `uv sync --frozen` from the lockfiles; base images are re-pulled on each deploy for security patches. Anyone who can push to `main` can run code on the mini, so keep 2FA on GitHub. |
| Data | Snapshot before every deploy, nightly backups, Time Machine. |
