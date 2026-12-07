import { SlashCommandBuilder, PermissionFlagsBits } from 'discord.js';

export const commands = [
  new SlashCommandBuilder()
    .setName('time')
    .setDescription('Clock in or out')
    .addSubcommand((s) =>
      s
        .setName('in')
        .setDescription('Start your shift')
        .addStringOption((o) => o.setName('note').setDescription('Optional note (e.g. "working from home")'))
    )
    .addSubcommand((s) =>
      s
        .setName('out')
        .setDescription('End your shift')
        .addStringOption((o) => o.setName('note').setDescription('Optional note'))
    ),

  new SlashCommandBuilder().setName('break').setDescription('Start a break (pauses your hours)'),

  new SlashCommandBuilder().setName('done').setDescription('End your break and get back to work'),

  new SlashCommandBuilder().setName('status').setDescription('See your current status and hours this week'),

  new SlashCommandBuilder()
    .setName('report')
    .setDescription('Weekly attendance and hours for everyone (managers)')
    .addIntegerOption((o) =>
      o
        .setName('weeks_ago')
        .setDescription('0 = this week (default), 1 = last week, 2 = two weeks ago...')
        .setMinValue(0)
        .setMaxValue(52)
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

  new SlashCommandBuilder()
    .setName('forceout')
    .setDescription('Clock out an employee who forgot (managers)')
    .addUserOption((o) => o.setName('employee').setDescription('Who to clock out').setRequired(true))
    .addStringOption((o) =>
      o
        .setName('at')
        .setDescription('Time they actually stopped today, e.g. 17:30 or 5:30pm (default: now)')
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
].map((c) => c.toJSON());
