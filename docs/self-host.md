# Run SmartyPrompts on a server

One gateway on a server, used from a browser, the desktop app and your phone. Your bots, chats and secrets live on
the server in one data folder.

## What you need

- A Linux server (amd64 or arm64) with 1 GB of memory and a few GB of disk. A small VPS or a home server is fine.
- Docker Engine with the Compose plugin (`docker compose version` answers). See
  [docs.docker.com/engine/install](https://docs.docker.com/engine/install/).
- For use beyond the server itself: a domain name pointing at the server, and ports 80 and 443 open, for HTTPS.
- A model key (Claude, OpenAI or another provider) or a local model the server can reach. You add it after
  installing.

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/michael-muir/smarty-prompts/main/infra/compose/install.sh | sh
```

This makes a `smartyprompts` folder with `compose.yaml` and `.env`, and starts the gateway. `.env` holds a new
random `GATEWAY_TOKEN`; keep it private. Running the script again never changes an existing `.env`.

Options, set before `sh`: `SMARTY_DIR` (the folder), `SMARTY_VERSION` (an image version, default `latest`),
`SMARTY_NO_START=1` (write the files only). Prefer to read the script first? Download it, read it, then run
`sh install.sh`.

The gateway now answers on `http://127.0.0.1:8787`, on the server only. Check it:

```sh
cd smartyprompts
docker compose ps        # "healthy" after a few seconds
```

### Make your account

Sign-in uses one account. Make it on the server (you're asked for the password; 10 characters or more):

```sh
docker compose exec gateway sh -c 'printf "Password: "; stty -echo; read -r p; stty echo; echo
  printf "%s\n" "$p" | node src/main.ts create-account admin'
```

Forgot it later? `reset-password` works the same way and signs out every browser (paired devices stay).

## HTTPS with Caddy

The gateway speaks plain HTTP. Put [Caddy](https://caddyserver.com/docs/install) in front: it gets and renews
certificates on its own. With your domain (here `bots.example.com`) pointing at the server, `/etc/caddy/Caddyfile`:

```
bots.example.com {
	reverse_proxy 127.0.0.1:8787
}
```

Then `sudo systemctl reload caddy`. Tell the gateway its public address, so pairing links carry it, by adding to
`.env`:

```sh
GATEWAY_PUBLIC_URL=https://bots.example.com
```

and `docker compose up -d`. Keep the gateway on 127.0.0.1 (the default) so it's only reachable through Caddy.

Caddy in a container instead? Run it on the same Compose network and use `reverse_proxy gateway:8787`.

## Connected apps: Google, Microsoft and custom apps

With `GATEWAY_PUBLIC_URL` set, signing in to a connected app sends the browser back to the server, at
`https://bots.example.com/oauth/callback`, instead of to `localhost` (which would be the computer the browser is on).
Settings › Connected apps shows this exact address in the connect form; register it in your own app:

- **Google**: create the OAuth client as a **Web application** (a Desktop app client only allows `localhost`) and
  add the address under **Authorized redirect URIs**.
- **Microsoft**: in the app registration, under **Mobile and desktop applications**, add the address as a redirect.
- **Custom apps** (MCP servers that ask you to sign in) register the address themselves; nothing to do.

A sign-in works once, only for the person who started it, and runs out after 10 minutes.

**Can't register the address?** Microsoft also signs in with a code: tick **Sign in with a code on another device**
(or press **Sign in with a code** on a connection), go to the address shown on any device and type the code. Turn on
**Allow public client flows** under Authentication in the app registration first. Google doesn't offer codes for
mail, calendar or Drive, so Google always uses the redirect.

## Connect the apps

- **Browser**: open `https://bots.example.com` and sign in with your account.
- **Desktop app**: on first run (or Settings › Where bots run), choose **My server**, enter
  `https://bots.example.com`, then your account's name and password. The app keeps its own device sign-in.
- **Phone**: in the app, choose **My server** and sign in the same way. Or pair with a code: make one on the
  server (it lasts 10 minutes and works once) and enter the address and code under **Scan a code**:

  ```sh
  docker compose exec gateway sh -c 'node -e "fetch(\"http://127.0.0.1:8787/api/v1/pairing\",{method:\"POST\",headers:{authorization:\"Bearer \"+process.env.GATEWAY_TOKEN}}).then(r=>r.json()).then(j=>console.log(j.code))"'
  ```

Then add a model key in Settings › Models from any of them.

## Messaging bridges

People can talk to the bots from Slack, Telegram, Discord or Microsoft Teams (Settings › Bridges). Slack, Telegram
and Discord connect out from the gateway and need nothing more. Teams needs an Azure Bot registration and the HTTPS
address above set as `GATEWAY_PUBLIC_URL`. The [bridges guide](bridges.md) has the steps for each app.

### Signal

Signal has no bot API, so the Signal bridge uses a phone number linked to a signal-cli REST API server, the way a
second device is linked. The Compose file has that server as an optional service; start it with the `signal`
profile:

```sh
cd smartyprompts
docker compose --profile signal up -d
```

The server has no password, so it publishes no port: only the gateway reaches it, at `http://signal-cli:8080` (the
bridge's default server URL). Its linked-device keys are in the `signal` volume; back it up like `data`, and keep it
as private. The image tag is pinned in `compose.yaml`; to update the server, change the tag there and run the
command again. Without `--profile signal`, `docker compose` commands leave the Signal server alone, so add the flag
to `pull`, `up` and `stop` while you use it. The [bridges guide](bridges.md#signal) covers linking the number.

## Update

```sh
cd smartyprompts
docker compose pull
docker compose up -d
```

Your data stays in the `data` volume. To stay on one version, set `SMARTY_VERSION=0.7.0` (for example) in `.env`
and run the same two commands. Release notes are on the GitHub releases page.

## Backups

Everything is in the `/data` volume: bots, chats, the account, and secrets (encrypted, with their key file beside
them, so keep the backup as private as the server). Stop the gateway so the database files are consistent, copy
the volume, and start it again:

```sh
cd smartyprompts
docker compose stop
docker run --rm -v smartyprompts_data:/data -v "$PWD":/backup debian:bookworm-slim \
  tar czf /backup/smartyprompts-$(date +%F).tar.gz -C /data .
chmod 600 smartyprompts-*.tar.gz
docker compose start
```

Restore onto a new server: install, `docker compose stop`, then unpack into the volume and start:

```sh
docker run --rm -v smartyprompts_data:/data -v "$PWD":/backup debian:bookworm-slim \
  sh -c 'tar xzf /backup/smartyprompts-2026-12-01.tar.gz -C /data && chown -R 1000:1000 /data'
docker compose start
```

Keep a copy of `.env` too: the apps' device sign-ins survive a restore, but `GATEWAY_TOKEN` lives only there.

## Good to know

- Bots on a server get plain folders in the data volume as their computer, not a desktop.
- The gateway refuses to listen beyond 127.0.0.1 without a token or an account. To open it to your network
  without Caddy (not recommended over the internet), set `SMARTY_BIND=0.0.0.0` in `.env`.
- Logs: `docker compose logs -f gateway`.
