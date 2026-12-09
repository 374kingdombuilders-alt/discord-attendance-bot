# Attendance Bot (Discord time clock)

Employees clock in and out with slash commands. Managers get a weekly table of hours per person and a CSV file for payroll.

## Commands

| Command | Who | What it does |
|---|---|---|
| `/time in [note]` | Everyone | Start your shift |
| `/time out [note]` | Everyone | End your shift and show hours worked |
| `/break` | Everyone | Start a break. Break time is not paid. |
| `/done` | Everyone | End your break and go back to work |
| `/status` | Everyone | Private: your status, hours today and hours this week |
| `/report [weeks_ago]` | Managers | Weekly table: hours per day for each person, totals, days worked, plus a CSV file. `weeks_ago:1` = last week |
| `/forceout @employee [at]` | Managers | Clock out someone who forgot, e.g. `at: 5:30pm` |

"Managers" means anyone with the **Manage Server** permission. To pick a different role, go to Server Settings → Integrations → Attendance Bot.

If `REPORT_CHANNEL_ID` is set, the bot also posts last week's report to that channel every **Sunday at 9 AM** (Philippine time).

### How hours are counted (set up for PH shifts)
- **Time zone:** Asia/Manila.
- **Hours worked** = time between clock-in and clock-out, minus breaks taken with `/break` and `/done`.
- **A shift counts on the day it starts.** A shift from Monday 10 PM to Tuesday 7 AM counts as Monday. Friday's 10 PM–7 AM shift counts as Friday, even though it ends on Saturday.
- **Weeks run Sunday to Saturday.** A Sunday 10 PM shift is in the same week as the Mon–Fri shifts that follow it.
- **Overtime (OT)** = hours past 8 in a single shift. For example, 10 PM to 9 AM with a 1-hour break is 10 hours worked, so 2 of them are OT. Set `OVERTIME_AFTER_HOURS` to change the 8.
- **Night hours** = hours actually worked between 10 PM and 6 AM, minus breaks. These are the hours that get the PH night-shift differential. The report doesn't calculate pay. It just gives payroll the hours.
- Anyone still clocked in gets a `*` in the report, and their hours are counted up to the moment the report was made.
- **No-break warning (⚠):** a finished shift with no `/break` logged that runs past 8 hours is flagged, because the employee probably forgot to log their unpaid hour. Flagged shifts show ⚠ in the table, are listed by name and date under the table, and are marked `NO BREAK LOGGED` in the CSV. The employee also sees a warning when they `/time out`. Hours are not changed automatically; the manager decides whether the extra hour is real overtime.

Example `/report`:
```
Employee   Sun   Mon   Tue   Wed   Thu   Fri   Sat  Total    OT
---------------------------------------------------------------
Ana          -  8:00  8:00 10:00  8:00  8:00     -  42:00  2:00
Bea       8:00  8:00  8:00  8:00  8:00  8:00     -  48:00     -
```
The attached CSV has one row per shift with these columns: time in, time out, breaks, hours worked, regular hours, OT hours and night-diff hours. It also has a weekly total row for each employee.

---

## Setup (about 10 minutes)

**Requires [Node.js](https://nodejs.org) 22.13 or newer.** The database is built into Node, so you don't install a separate one.

### 1. Create the bot in Discord
1. Go to https://discord.com/developers/applications → **New Application** → give it a name (e.g. "Time Clock").
2. On the **General Information** page, copy the **Application ID**. This is your `CLIENT_ID`.
3. Open the **Bot** page → **Reset Token** → copy the token. This is your `DISCORD_TOKEN`. Keep it secret.
4. Open **OAuth2 → URL Generator** and tick **`bot`** and **`applications.commands`**. Under Bot Permissions, tick **Send Messages**, **Embed Links** and **Attach Files**. Open the URL it generates and add the bot to your server.

### 2. Get your server ID
In Discord, go to User Settings → Advanced → turn on **Developer Mode**. Then right-click your server icon → **Copy Server ID**. This is your `GUILD_ID`.

For the automatic Monday report, right-click the channel you want it posted in → **Copy Channel ID**. This is your `REPORT_CHANNEL_ID`.

### 3. Configure and run
```powershell
Copy-Item .env.example .env
```
Open `.env` and fill in the values. `TZ` is already set to `Asia/Manila`. Then run:

```powershell
npm install
```
```powershell
npm run deploy
```
```powershell
npm start
```
When it's working you'll see `Logged in as Time Clock#1234`. `npm run deploy` only needs to run once, and again only if the commands change.

### Keeping it running 24/7 (cloud hosting)
The bot only works while it's running somewhere. To keep it on when your PC is off, host it in the cloud. The repo includes a `Dockerfile`, so it runs on any host that supports Docker. On startup the container registers the slash commands and then starts the bot. The database is stored at `/data/attendance.db`, so **always attach a persistent volume at `/data`**. Without one, all time records are wiped on every redeploy.

#### Option A: Railway (easiest, about $5/month)
1. Sign in at https://railway.com with GitHub → **New Project** → **Deploy from GitHub repo** → pick this repo. Railway finds `railway.json` and builds the `Dockerfile`.
2. Open the service → **Variables** and add `DISCORD_TOKEN`, `CLIENT_ID`, `GUILD_ID`, plus any optional ones from `.env.example` (`REPORT_CHANNEL_ID`, etc.). `TZ` already defaults to `Asia/Manila`.
3. Right-click the service → **Attach Volume** → mount path **`/data`**.
4. Redeploy. The **Deployments → Logs** tab should show `Logged in as ...`.

Every push to `main` redeploys automatically, and the bot restarts by itself if it crashes.

#### Option B: Free — Google Cloud e2-micro (Always Free)
Google's free tier includes one small always-on VM. A card is required to verify the account, but this bot fits within the free limits.

1. Sign up at https://cloud.google.com/free and open **Compute Engine → VM instances → Create instance**.
2. Use these settings. Anything else may be billed:
   - **Region:** `us-west1`, `us-central1` or `us-east1` (the only free regions)
   - **Machine type:** `e2-micro`
   - **Boot disk:** Debian 12, **Standard persistent disk** (not the default "Balanced"), 30 GB or less
3. Click **Create**, then click **SSH** next to the new VM to open a terminal in your browser.
4. Paste these commands:
   ```bash
   sudo apt update && sudo apt install -y docker.io git
   git clone https://github.com/374kingdombuilders-alt/discord-attendance-bot && cd discord-attendance-bot
   cp .env.example .env && nano .env   # fill in the values, then Ctrl+O, Enter, Ctrl+X
   sudo docker build -t attendance-bot .
   sudo docker run -d --name attendance-bot --restart unless-stopped --env-file .env -v attendance-data:/data attendance-bot
   sudo docker logs -f attendance-bot   # wait for "Logged in as ...", then Ctrl+C
   ```
5. To update the bot later:
   ```bash
   cd discord-attendance-bot && git pull && sudo docker build -t attendance-bot . \
     && sudo docker rm -f attendance-bot \
     && sudo docker run -d --name attendance-bot --restart unless-stopped --env-file .env -v attendance-data:/data attendance-bot
   ```
   Time records live in the `attendance-data` volume, so they are kept when you update.

Oracle Cloud Always Free also works with the same commands, but Oracle can reclaim free VMs that sit mostly idle, which a time-clock bot usually does.

#### Option C: Any other Linux server with Docker
```bash
git clone https://github.com/374kingdombuilders-alt/discord-attendance-bot && cd discord-attendance-bot
cp .env.example .env   # then fill in the values
docker build -t attendance-bot .
docker run -d --name attendance-bot --restart unless-stopped --env-file .env -v attendance-data:/data attendance-bot
```
`--restart unless-stopped` brings the bot back after crashes and server reboots. Check it with `docker logs -f attendance-bot`.

> Run only **one** copy of the bot at a time. Stop the one on your PC once the hosted one is online, otherwise both copies receive commands and time records end up split across two databases.

### Tests
```powershell
npm test
```
