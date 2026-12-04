# Deploying on the Mac mini

One container (gunicorn, non-root, read-only filesystem) behind a Cloudflare Tunnel, so no router ports are
open. A launchd job polls `main` every 2 minutes and redeploys when it moves: build, then tests (inside the
image build), then a data snapshot, swap, and a healthcheck with automatic rollback.

```
~/rpgpunk/
  src/       clone of main, managed by deploy.sh (don't edit here: it is force-checked-out)
  data/      db.json, uploads/, secret_key   ->  /data in the container
  backups/   pre-deploy-* (last 10) and nightly-* (last 14)
  state/     deployed / failed commit, build.log, failed-<sha>.log
  logs/      deploy.log, backup.log
  .env       settings + tunnel token (chmod 600)
```

Files: [Dockerfile](Dockerfile), [deploy/compose.yaml](deploy/compose.yaml), [deploy/deploy.sh](deploy/deploy.sh),
[deploy/backup.sh](deploy/backup.sh), [deploy/install-launchd.sh](deploy/install-launchd.sh),
[deploy/env.example](deploy/env.example).

## 1. The Mac

- **System Settings → Privacy & Security:** FileVault on and the firewall on (Options → stealth mode).
- **General → Software Update → Automatic updates:** turn on "Install Security Responses and system files".
- **Energy:** prevent automatic sleeping, and turn on "Start up automatically after a power failure".
  With FileVault on, someone has to unlock the mini after a power cut; that's the trade-off for disk encryption.
- **General → Sharing:** everything off. If you want remote admin, use Tailscale SSH or Screen Sharing over
  Tailscale rather than opening Remote Login to the LAN.
- Install the Xcode command line tools (for git): `xcode-select --install`.
- Install **OrbStack** and turn on **Start at login** in its settings.
- Keep the install under `~/rpgpunk`, not `~/Documents` or `~/Desktop`: macOS privacy prompts would block
  the launchd jobs there.

## 2. Code and settings

```bash
mkdir -p ~/rpgpunk && cd ~/rpgpunk
git clone https://github.com/AndreiGhita2002/rpgpunk.git src
cp src/deploy/env.example .env && chmod 600 .env
open -e .env     # set RPGPUNK_HOME=/Users/<you>/rpgpunk, RPGPUNK_PUBLIC_URL, TUNNEL_TOKEN
```

The repo is public, so the clone needs no credentials. If you make it private later, add a **read-only deploy
key** (GitHub → Settings → Deploy keys) and switch the remote to SSH. Don't use a personal token: it can do
far more than read one repo.

## 3. Cloudflare Tunnel

1. Add your domain to Cloudflare (free plan) if it isn't there already.
2. Go to **Zero Trust → Networks → Tunnels → Create a tunnel → Cloudflared**. Name it `rpgpunk` and copy the
   token from the install command into `TUNNEL_TOKEN` in `.env`. Skip the install step itself: compose runs
   cloudflared for you.
3. **Public hostname:** `rpg.<your domain>`, service **HTTP** → `app:8000` (the compose service name, not localhost).
4. **SSL/TLS:** turn on "Always Use HTTPS" and set the minimum TLS version to 1.2.
5. *Optional extra lock:* **Zero Trust → Access → Applications → Self-hosted** for `rpg.<your domain>`, with a
   policy that allows the players' emails (one-time PIN login). Strangers then never reach the app at all.
   Players log in to Access once a month, then use their token as usual.

**No domain?** Use Tailscale Funnel instead. In `.env` set `COMPOSE_PROFILES=` (empty) and
`RPGPUNK_PUBLIC_URL=https://<mini>.<tailnet>.ts.net`, then run `tailscale funnel --bg 8080` on the mini.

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
alias rpc='docker compose -f ~/rpgpunk/src/deploy/compose.yaml --env-file ~/rpgpunk/.env'   # add to ~/.zshrc
rpc ps                                     # app (healthy) + cloudflared
rpc exec app rpgpunk create-user --dm      # DM token (also: create-user, users, reissue <name>)
curl -sI https://rpg.<your domain>/ | grep -i -E 'strict-transport|content-security'
```

The container runs as uid 10001 and writes to the `data/` bind mount. This hasn't been tested on OrbStack. If
the first start fails with `Permission denied` on `/data`, look at `rpc logs app` and check who owns `data/`.

## 6. Auto-update and nightly backups

```bash
~/rpgpunk/src/deploy/install-launchd.sh
```

From now on, pushing to `main` deploys within about 2 minutes. What happens on failure:

- **The build or tests fail:** nothing changes and the old version keeps running. The commit is marked failed
  and is not retried; push a fix or run `deploy.sh --force`. The output is in `state/build.log`.
- **The new container isn't healthy after 2 minutes:** the previous image is restarted automatically. The app
  logs are in `state/failed-<sha>.log`, and the data from just before the deploy is in `backups/pre-deploy-*`.

Set `NTFY_URL` in `.env` to get a phone notification for every deploy and failure (install the ntfy app and
subscribe to a long random topic name).

Restoring a backup: `rpc stop app`, move `data/` aside, `tar -xzf backups/<file> -C ~/rpgpunk`, then `rpc up -d app`.
Time Machine covers `~/rpgpunk/backups` if it's turned on. That's your off-machine copy.

## Security summary

| Layer | What protects it |
|---|---|
| Network | No open ports. cloudflared dials out; the app is published on 127.0.0.1 only. Optional Cloudflare Access in front. |
| Transport | HTTPS at Cloudflare, HSTS, session cookie `Secure` + `HttpOnly` + `SameSite=Lax`. |
| App | Access tokens stored hashed. Login rate limit per real client IP (`RPGPUNK_BEHIND_PROXY`). CSP, `nosniff`, framing limited to the same origin. Uploaded files are served with a `sandbox` CSP, so an uploaded SVG can't run script. Socket.IO only accepts the public origin. |
| Container | Non-root user, read-only root filesystem, all capabilities dropped, `no-new-privileges`, memory/CPU/pid limits. Only `data/` is writable. |
| Supply chain | `npm ci` and `uv sync --frozen` from the lockfiles; base images are re-pulled on each deploy for security patches. Anyone who can push to `main` can run code on the mini, so keep 2FA on GitHub. |
| Data | Snapshot before every deploy, nightly backups, Time Machine. |
