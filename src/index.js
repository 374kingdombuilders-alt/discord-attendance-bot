import { Client, GatewayIntentBits, EmbedBuilder, AttachmentBuilder, MessageFlags, Events } from 'discord.js';
import { openDb, PUNCH } from './db.js';
import {
  statusFromLast,
  buildShifts,
  buildWeeklyReport,
  weekStart,
  addDays,
  hm,
  decimalHours,
  reportTable,
  reportCsv,
  weekLabel,
  parseClockTime,
  fmtDate,
} from './hours.js';

const { DISCORD_TOKEN, REPORT_CHANNEL_ID } = process.env;
const num = (v, d) => (v === undefined || v === '' ? d : Number(v));
const OPTS = {
  weekStartDay: num(process.env.WEEK_START_DAY, 0), // 0 = Sunday
  overtimeAfterHours: num(process.env.OVERTIME_AFTER_HOURS, 8),
  nightStartHour: 22,
  nightEndHour: 6,
};
const REPORT_DAY = num(process.env.REPORT_DAY, OPTS.weekStartDay);
const REPORT_HOUR = num(process.env.REPORT_HOUR, 9);
if (!DISCORD_TOKEN) {
  console.error('Missing DISCORD_TOKEN in .env');
  process.exit(1);
}

const db = openDb(process.env.DB_PATH ?? 'data/attendance.db');
const client = new Client({ intents: [GatewayIntentBits.Guilds] });

// Discord renders <t:...> in each viewer's own time zone.
const at = (ms, style = 't') => `<t:${Math.floor(ms / 1000)}:${style}>`;
const nameOf = (i) => i.member?.displayName ?? i.user.globalName ?? i.user.username;
const DAY = 24 * 3600 * 1000;

/** The shift currently in progress (or just ended) for a user. */
function currentShift(userId, now = Date.now()) {
  const lastIn = db.lastOfType(userId, PUNCH.IN);
  if (!lastIn) return null;
  const shifts = buildShifts(db.userPunchesBetween(userId, lastIn.ts, now + 1), now, OPTS);
  return shifts[shifts.length - 1] ?? null;
}

function weeklyReport(weeksAgo = 0, now = Date.now()) {
  const start = addDays(weekStart(new Date(now), OPTS.weekStartDay), -7 * weeksAgo);
  const end = addDays(start, 7);
  const punches = db.punchesBetween(start.getTime() - 2 * DAY, end.getTime());
  return buildWeeklyReport(punches, start, now, OPTS);
}

function reportMessage(report, title) {
  const embed = new EmbedBuilder()
    .setTitle(title)
    .setDescription(
      report.rows.length
        ? '```\n' + reportTable(report) + '\n```'
        : '_No one clocked in this week._'
    )
    .setColor(0x2b7de9)
    .setTimestamp(new Date());

  if (report.rows.length) {
    embed.addFields(
      {
        name: 'Totals (decimal hours)',
        value: report.rows
          .map(
            (r) =>
              `**${r.name}** — ${decimalHours(r.totalMs)} h · OT ${decimalHours(r.overtimeMs)} h · ` +
              `Night ${decimalHours(r.nightMs)} h · ${r.daysWorked} days · breaks ${hm(r.breakMs)}`
          )
          .join('\n'),
      },
      { name: 'All employees', value: `${decimalHours(report.grandTotalMs)} h`, inline: true }
    );
    const flagged = report.rows.flatMap((r) =>
      r.noBreakShifts.map((s) => `**${r.name}** — ${fmtDate(s.start).replace(/, \d{4}$/, '')} shift: ${decimalHours(s.workedMs)} h, OT ${decimalHours(s.overtimeMs)} h`)
    );
    if (flagged.length) {
      embed.addFields({
        name: '⚠ No break logged — check before approving overtime',
        value: flagged.join('\n').slice(0, 1024),
      });
    }
    const notes = [
      `OT = hours past ${report.overtimeAfterHours} in one shift. Night = hours worked 10 PM–6 AM.`,
      'Shifts count on the day they start.',
    ];
    if (report.rows.some((r) => r.hasOpenShift)) notes.push('* still clocked in — hours counted up to now');
    if (report.rows.some((r) => r.noBreakShifts.length)) notes.push('⚠ has a long shift with no break logged');
    embed.setFooter({ text: notes.join('\n') });
  }

  const fileName = `attendance-${new Date(report.from).toISOString().slice(0, 10)}.csv`;
  const files = report.rows.length
    ? [new AttachmentBuilder(Buffer.from(reportCsv(report), 'utf8'), { name: fileName })]
    : [];
  return { embeds: [embed], files };
}

// ---------- command handlers ----------

const handlers = {
  async time(i) {
    const sub = i.options.getSubcommand();
    const note = i.options.getString('note');
    const status = statusFromLast(db.lastPunch(i.user.id));
    const now = Date.now();

    if (sub === 'in') {
      if (status !== 'off') {
        return i.reply({ content: `You're already clocked in${status === 'break' ? ' (on break — use `/done`)' : ''}.`, flags: MessageFlags.Ephemeral });
      }
      db.addPunch(i.user.id, nameOf(i), PUNCH.IN, now, note);
      return i.reply(`🟢 **${nameOf(i)}** clocked in at ${at(now)}${note ? ` — _${note}_` : ''}`);
    }

    // out
    if (status === 'off') {
      return i.reply({ content: "You're not clocked in. Use `/time in` first.", flags: MessageFlags.Ephemeral });
    }
    db.addPunch(i.user.id, nameOf(i), PUNCH.OUT, now, note);
    const s = currentShift(i.user.id, now);
    return i.reply(
      `🔴 **${nameOf(i)}** clocked out at ${at(now)} — worked **${hm(s.workedMs)}**` +
        (s.overtimeMs ? ` incl. **${hm(s.overtimeMs)} overtime**` : '') +
        (s.breakMs ? ` (breaks ${hm(s.breakMs)})` : '') +
        (note ? ` — _${note}_` : '') +
        (s.noBreak
          ? `\n⚠ No break was logged this shift, so all ${hm(s.workedMs)} counted as worked. ` +
            'If you took your 1-hour break, tell your manager so your overtime can be corrected.'
          : '')
    );
  },

  async break(i) {
    const status = statusFromLast(db.lastPunch(i.user.id));
    if (status === 'off') return i.reply({ content: "You're not clocked in. Use `/time in` first.", flags: MessageFlags.Ephemeral });
    if (status === 'break') return i.reply({ content: "You're already on break. Use `/done` when you're back.", flags: MessageFlags.Ephemeral });
    const now = Date.now();
    db.addPunch(i.user.id, nameOf(i), PUNCH.BREAK_START, now);
    return i.reply(`☕ **${nameOf(i)}** started a break at ${at(now)}`);
  },

  async done(i) {
    const status = statusFromLast(db.lastPunch(i.user.id));
    if (status !== 'break') {
      return i.reply({
        content: status === 'off' ? "You're not clocked in." : "You're not on a break. (To end your shift, use `/time out`.)",
        flags: MessageFlags.Ephemeral,
      });
    }
    const now = Date.now();
    const started = db.lastOfType(i.user.id, PUNCH.BREAK_START).ts;
    db.addPunch(i.user.id, nameOf(i), PUNCH.BREAK_END, now);
    return i.reply(`✅ **${nameOf(i)}** is back from break at ${at(now)} (break: ${hm(now - started)})`);
  },

  async status(i) {
    const now = Date.now();
    const status = statusFromLast(db.lastPunch(i.user.id));
    const report = weeklyReport(0, now);
    const me = report.rows.find((r) => r.userId === i.user.id);
    const label = { off: '⚪ Clocked out', working: '🟢 Working', break: '☕ On break' }[status];
    let msg = `**Status:** ${label}`;
    if (status !== 'off') {
      const s = currentShift(i.user.id, now);
      msg += ` since ${at(s.start)} — this shift: **${hm(s.workedMs)}**`;
    }
    if (status !== 'off') {
      const s = currentShift(i.user.id, now);
      if (s.overtimeMs) msg += ` (overtime ${hm(s.overtimeMs)})`;
    }
    msg += `\n**This week:** ${hm(me?.totalMs ?? 0)} (${decimalHours(me?.totalMs ?? 0)} h)`;
    if (me?.overtimeMs) msg += ` · overtime ${hm(me.overtimeMs)}`;
    return i.reply({ content: msg, flags: MessageFlags.Ephemeral });
  },

  async report(i) {
    await i.deferReply();
    const weeksAgo = i.options.getInteger('weeks_ago') ?? 0;
    const report = weeklyReport(weeksAgo);
    const which = weeksAgo === 0 ? 'This week' : weeksAgo === 1 ? 'Last week' : `${weeksAgo} weeks ago`;
    return i.editReply(reportMessage(report, `📋 Attendance — ${which} (${weekLabel(report)})`));
  },

  async forceout(i) {
    const user = i.options.getUser('employee');
    const atText = i.options.getString('at');
    const last = db.lastPunch(user.id);
    if (statusFromLast(last) === 'off') {
      return i.reply({ content: `${user} isn't clocked in.`, flags: MessageFlags.Ephemeral });
    }
    const now = Date.now();
    let ts = now;
    if (atText) {
      ts = parseClockTime(atText, new Date(now));
      if (ts === null) return i.reply({ content: `Couldn't read "${atText}". Try 17:30 or 5:30pm.`, flags: MessageFlags.Ephemeral });
      if (ts > now) ts -= DAY; // e.g. it's 1am and they meant 11pm yesterday
      if (ts < last.ts) {
        return i.reply({ content: `That's before their last punch (${at(last.ts, 'f')}). Pick a later time.`, flags: MessageFlags.Ephemeral });
      }
    }
    db.addPunch(user.id, last.user_name, PUNCH.OUT, ts, `forced out by ${nameOf(i)}`);
    const s = currentShift(user.id, now);
    return i.reply(`🔴 **${last.user_name}** was clocked out at ${at(ts, 'f')} by ${nameOf(i)} — worked **${hm(s.workedMs)}**`);
  },
};

client.on(Events.InteractionCreate, async (i) => {
  if (!i.isChatInputCommand()) return;
  const handler = handlers[i.commandName];
  if (!handler) return;
  try {
    await handler(i);
  } catch (err) {
    console.error(`Error in /${i.commandName}:`, err);
    const msg = { content: 'Something went wrong. Please try again.', flags: MessageFlags.Ephemeral };
    if (i.deferred || i.replied) await i.followUp(msg).catch(() => {});
    else await i.reply(msg).catch(() => {});
  }
});

// ---------- automatic Monday report ----------

async function maybePostWeeklyReport() {
  if (!REPORT_CHANNEL_ID) return;
  const now = new Date();
  if (now.getDay() !== REPORT_DAY || now.getHours() < REPORT_HOUR) return;
  const report = weeklyReport(1, now.getTime());
  const key = String(report.from);
  if (db.getSetting('last_auto_report') === key) return;
  const channel = await client.channels.fetch(REPORT_CHANNEL_ID).catch(() => null);
  if (!channel?.isTextBased()) {
    console.error(`REPORT_CHANNEL_ID ${REPORT_CHANNEL_ID} not found or not a text channel`);
    return;
  }
  await channel.send(reportMessage(report, `📋 Weekly Attendance (${weekLabel(report)})`));
  db.setSetting('last_auto_report', key);
  console.log(`Posted weekly report for ${weekLabel(report)}`);
}

client.once(Events.ClientReady, (c) => {
  console.log(`Logged in as ${c.user.tag} (time zone: ${Intl.DateTimeFormat().resolvedOptions().timeZone})`);
  maybePostWeeklyReport().catch(console.error);
  setInterval(() => maybePostWeeklyReport().catch(console.error), 5 * 60 * 1000);
});

// Hosts send SIGTERM on redeploy/restart: disconnect and close the database cleanly.
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, async () => {
    console.log(`${sig} received, shutting down`);
    await client.destroy().catch(() => {});
    db.raw.close();
    process.exit(0);
  });
}

client.login(DISCORD_TOKEN);
