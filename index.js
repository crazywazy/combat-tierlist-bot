require('dotenv').config();
const { 
    Client, 
    GatewayIntentBits, 
    SlashCommandBuilder, 
    ButtonBuilder, 
    ButtonStyle, 
    ActionRowBuilder, 
    EmbedBuilder, 
    PermissionFlagsBits,
    ChannelType
} = require('discord.js');

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.MessageContent,
    ]
});

// ==================== DATA STORAGE ====================

const activeQueues = new Map();      // guildId -> queue data
const activeMatches = new Map();       // guildId -> { testerId, playerId, region }

// Region config
const REGIONS = {
    NA: { waitlist: process.env.WAITLIST_NA_ROLE_ID, intest: process.env.INTEST_NA_ROLE_ID, channel: process.env.TEST_SESSION_NA_CHANNEL_ID },
    EU: { waitlist: process.env.WAITLIST_EU_ROLE_ID, intest: process.env.INTEST_EU_ROLE_ID, channel: process.env.TEST_SESSION_EU_CHANNEL_ID },
    AS: { waitlist: process.env.WAITLIST_AS_ROLE_ID, intest: process.env.INTEST_AS_ROLE_ID, channel: process.env.TEST_SESSION_AS_CHANNEL_ID }
};

// ==================== HELPER FUNCTIONS ====================

function isTester(member) {
    const testerRoleId = process.env.TESTER_ROLE_ID;
    return member.roles.cache.has(testerRoleId) || member.permissions.has(PermissionFlagsBits.Administrator);
}

function getUserRegion(member) {
    for (const [region, config] of Object.entries(REGIONS)) {
        if (member.roles.cache.has(config.waitlist)) return region;
    }
    return null;
}

// ==================== SLASH COMMANDS ====================

const commands = [
    // ─── QUEUE COMMANDS (TESTERS ONLY) ───
    new SlashCommandBuilder()
        .setName('startqueue')
        .setDescription('Start a new tierlist queue (Testers only)')
        .addStringOption(option =>
            option
                .setName('region')
                .setDescription('Which region queue')
                .setRequired(true)
                .addChoices(
                    { name: 'NA', value: 'NA' },
                    { name: 'EU', value: 'EU' },
                    { name: 'AS', value: 'AS' }
                )
        )
        .addIntegerOption(option =>
            option
                .setName('max_players')
                .setDescription('Maximum players (empty = unlimited)')
                .setMinValue(1)
                .setMaxValue(100)
                .setRequired(false)
        )
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages),

    new SlashCommandBuilder()
        .setName('next')
        .setDescription('Send next player in line to test (Testers only)')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages),

    new SlashCommandBuilder()
        .setName('endqueue')
        .setDescription('End the current queue (Testers only)')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages),

    // ─── UTILITY COMMANDS ───
    new SlashCommandBuilder()
        .setName('queueinfo')
        .setDescription('Show current queue status'),

    new SlashCommandBuilder()
        .setName('setupwaitlist')
        .setDescription('Post the waitlist signup embed in the request-test channel (Testers only)')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages),

    // ─── MODERATION COMMANDS ───
    new SlashCommandBuilder()
        .setName('kick')
        .setDescription('Kick a user from the server')
        .addUserOption(option => option.setName('user').setDescription('User to kick').setRequired(true))
        .addStringOption(option => option.setName('reason').setDescription('Reason').setRequired(false))
        .setDefaultMemberPermissions(PermissionFlagsBits.KickMembers),

    new SlashCommandBuilder()
        .setName('ban')
        .setDescription('Ban a user from the server')
        .addUserOption(option => option.setName('user').setDescription('User to ban').setRequired(true))
        .addStringOption(option => option.setName('reason').setDescription('Reason').setRequired(false))
        .addIntegerOption(option => 
            option.setName('days').setDescription('Days of messages to delete (0-7)').setMinValue(0).setMaxValue(7).setRequired(false)
        )
        .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers),

    new SlashCommandBuilder()
        .setName('mute')
        .setDescription('Timeout (mute) a user')
        .addUserOption(option => option.setName('user').setDescription('User to mute').setRequired(true))
        .addIntegerOption(option => option.setName('minutes').setDescription('Duration in minutes').setMinValue(1).setMaxValue(40320).setRequired(true))
        .addStringOption(option => option.setName('reason').setDescription('Reason').setRequired(false))
        .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers),

    new SlashCommandBuilder()
        .setName('unmute')
        .setDescription('Remove timeout from a user')
        .addUserOption(option => option.setName('user').setDescription('User to unmute').setRequired(true))
        .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers),

    new SlashCommandBuilder()
        .setName('warn')
        .setDescription('Warn a user')
        .addUserOption(option => option.setName('user').setDescription('User to warn').setRequired(true))
        .addStringOption(option => option.setName('reason').setDescription('Reason').setRequired(true))
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages),

    new SlashCommandBuilder()
        .setName('purge')
        .setDescription('Delete messages in bulk')
        .addIntegerOption(option => option.setName('amount').setDescription('Number of messages (1-100)').setMinValue(1).setMaxValue(100).setRequired(true))
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages),

    new SlashCommandBuilder()
        .setName('userinfo')
        .setDescription('Show information about a user')
        .addUserOption(option => option.setName('user').setDescription('User to check').setRequired(false)),

    new SlashCommandBuilder()
        .setName('serverinfo')
        .setDescription('Show server information'),
];

// ==================== BOT READY ====================

client.once('ready', async () => {
    console.log(`✅ Logged in as ${client.user.tag}`);
    
    const guild = client.guilds.cache.get(process.env.GUILD_ID);
    if (guild) {
        try {
            await guild.commands.set(commands.map(cmd => cmd.toJSON()));
            console.log('✅ Slash commands registered');
        } catch (error) {
            console.error('❌ Error registering commands:', error);
        }
    }
});

// ==================== INTERACTION HANDLER ====================

client.on('interactionCreate', async (interaction) => {
    if (!interaction.guild) return;

    // ─── SLASH COMMANDS ───
    if (interaction.isChatInputCommand()) {
        const { commandName } = interaction;

        // ═══════════════════════════════════════
        // WAITLIST SIGNUP MENU
        // ═══════════════════════════════════════

        if (commandName === 'setupwaitlist') {
            if (!isTester(interaction.member)) {
                return interaction.reply({ content: '❌ Testers only!', ephemeral: true });
            }

            const channel = await client.channels.fetch(process.env.REQUEST_TEST_CHANNEL_ID).catch(() => null);
            if (!channel) {
                return interaction.reply({ content: '❌ Request test channel not found! Check .env', ephemeral: true });
            }

            const signupEmbed = new EmbedBuilder()
                .setTitle('📝 Enter Waitlist')
                .setDescription('Click your region below to join the waitlist!\n\nYou will be pinged when a tester is ready for you.')
                .setColor(0x5865F2)
                .addFields(
                    { name: '🌍 NA', value: 'North America Region', inline: true },
                    { name: '🌍 EU', value: 'Europe Region', inline: true },
                    { name: '🌍 AS', value: 'Asia Region', inline: true }
                )
                .setFooter({ text: 'You can only be in ONE region waitlist at a time.' })
                .setTimestamp();

            const naButton = new ButtonBuilder()
                .setCustomId('signup_na')
                .setLabel('Enter NA Waitlist')
                .setStyle(ButtonStyle.Primary)
                .setEmoji('🇺🇸');

            const euButton = new ButtonBuilder()
                .setCustomId('signup_eu')
                .setLabel('Enter EU Waitlist')
                .setStyle(ButtonStyle.Success)
                .setEmoji('🇪🇺');

            const asButton = new ButtonBuilder()
                .setCustomId('signup_as')
                .setLabel('Enter AS Waitlist')
                .setStyle(ButtonStyle.Danger)
                .setEmoji('🇯🇵');

            const row = new ActionRowBuilder().addComponents(naButton, euButton, asButton);

            await channel.send({ embeds: [signupEmbed], components: [row] });
            await interaction.reply({ content: `✅ Waitlist signup menu posted in <#${channel.id}>!`, ephemeral: true });
        }

        // ═══════════════════════════════════════
        // QUEUE COMMANDS (TESTERS ONLY)
        // ═══════════════════════════════════════

        // ─── START QUEUE ───
        else if (commandName === 'startqueue') {
            if (!isTester(interaction.member)) {
                return interaction.reply({ content: '❌ Only testers can start queues!', ephemeral: true });
            }

            if (activeQueues.has(interaction.guild.id)) {
                return interaction.reply({ content: '❌ A queue is already active! End it first with `/endqueue`', ephemeral: true });
            }

            const region = interaction.options.getString('region');
            const maxPlayers = interaction.options.getInteger('max_players');
            const maxDisplay = maxPlayers || '∞';
            const regionConfig = REGIONS[region];

            await interaction.deferReply({ ephemeral: true });

            const queueEmbed = new EmbedBuilder()
                .setTitle(`⚔️ ${region} Combat Tierlist Queue`)
                .setDescription(`**Host:** <@${interaction.user.id}>\nA new ${region} queue has started! Click **Join Queue** to participate.`)
                .setColor(0x00FF00)
                .setThumbnail(interaction.user.displayAvatarURL())
                .addFields(
                    { name: '📊 Players', value: `0/${maxDisplay}`, inline: true },
                    { name: '🟢 Status', value: 'Open', inline: true },
                    { name: '🌍 Region', value: region, inline: true }
                )
                .setTimestamp()
                .setFooter({ text: `Host: ${interaction.user.username} | ${maxPlayers ? `Max ${maxPlayers} players` : 'Unlimited players'}` });

            const joinButton = new ButtonBuilder()
                .setCustomId(`join_queue_${region}`)
                .setLabel('Join Queue')
                .setStyle(ButtonStyle.Success)
                .setEmoji('⚔️');

            const leaveButton = new ButtonBuilder()
                .setCustomId(`leave_queue_${region}`)
                .setLabel('Leave Queue')
                .setStyle(ButtonStyle.Danger)
                .setEmoji('🚪');

            const row = new ActionRowBuilder().addComponents(joinButton, leaveButton);

            // Ping the waitlist role for this region
            const pingContent = `<@&${regionConfig.waitlist}>`;

            const queueMessage = await interaction.channel.send({
                content: pingContent,
                embeds: [queueEmbed],
                components: [row],
                allowedMentions: { roles: [regionConfig.waitlist] }
            });

            activeQueues.set(interaction.guild.id, {
                region: region,
                channelId: interaction.channel.id,
                messageId: queueMessage.id,
                hostId: interaction.user.id,
                hostName: interaction.user.username,
                members: [],
                maxPlayers: maxPlayers || null,
                startedAt: Date.now(),
                processedCount: 0
            });

            await interaction.editReply({ 
                content: `✅ **${region}** Queue started by **${interaction.user.username}**!${maxPlayers ? ` (Max: ${maxPlayers})` : ''}` 
            });
        }

        // ─── NEXT ───
        else if (commandName === 'next') {
            if (!isTester(interaction.member)) {
                return interaction.reply({ content: '❌ Only testers can use next!', ephemeral: true });
            }

            const queue = activeQueues.get(interaction.guild.id);
            if (!queue) {
                return interaction.reply({ content: '❌ No active queue!', ephemeral: true });
            }

            // Remove previous in-test role if exists
            const prevMatch = activeMatches.get(interaction.guild.id);
            if (prevMatch) {
                try {
                    const prevPlayer = await interaction.guild.members.fetch(prevMatch.playerId);
                    const prevIntestRole = REGIONS[prevMatch.region].intest;
                    if (prevPlayer && prevIntestRole) {
                        await prevPlayer.roles.remove(prevIntestRole);
                    }
                } catch (err) {
                    console.log('Could not remove previous in-test role:', err.message);
                }
                activeMatches.delete(interaction.guild.id);
            }

            const nextIndex = queue.processedCount;
            if (nextIndex >= queue.members.length) {
                return interaction.reply({ 
                    content: '❌ No more players in queue! Use `/endqueue` to finish.', 
                    ephemeral: true 
                });
            }

            const playerId = queue.members[nextIndex];
            const player = await interaction.guild.members.fetch(playerId).catch(() => null);
            
            if (!player) {
                queue.processedCount++;
                return interaction.reply({ 
                    content: `⚠️ Player <@${playerId}> is no longer in the server. Skipped. Use \`/next\` again.`, 
                    ephemeral: true 
                });
            }

            const region = queue.region;
            const regionConfig = REGIONS[region];

            // Give in-test role
            if (regionConfig.intest) {
                await player.roles.add(regionConfig.intest).catch(() => {});
            }

            // Store match data
            activeMatches.set(interaction.guild.id, {
                testerId: interaction.user.id,
                playerId: playerId,
                region: region,
                queueIndex: nextIndex
            });

            queue.processedCount++;

            // Update queue message
            try {
                const queueChannel = await client.channels.fetch(queue.channelId);
                const queueMsg = await queueChannel.messages.fetch(queue.messageId);
                const updatedEmbed = EmbedBuilder.from(queueMsg.embeds[0])
                    .spliceFields(1, 1, { 
                        name: '🟡 Status', 
                        value: `Testing: ${player.user.username}`, 
                        inline: true 
                    });
                await queueMsg.edit({ embeds: [updatedEmbed] });
            } catch (err) {
                console.log('Queue update error:', err.message);
            }

            // Ping in test session channel
            const testChannel = await client.channels.fetch(regionConfig.channel).catch(() => null);
            if (testChannel) {
                const testEmbed = new EmbedBuilder()
                    .setTitle(`🔔 ${region} Test Session`)
                    .setDescription(`**Player:** <@${playerId}>\n**Tester:** <@${interaction.user.id}>\n\nTester, please get their IGN and start the test!`)
                    .setColor(0xFFA500)
                    .addFields(
                        { name: 'Queue Position', value: `#${nextIndex + 1}`, inline: true },
                        { name: 'Total Tested', value: `${queue.processedCount}/${queue.members.length}`, inline: true }
                    )
                    .setTimestamp();

                await testChannel.send({
                    content: `<@${playerId}> <@${interaction.user.id}>`,
                    embeds: [testEmbed]
                });
            }

            await interaction.reply({ 
                content: `✅ **${player.user.username}** (${region}) is up! Pinged in <#${regionConfig.channel}>.`, 
                ephemeral: true 
            });
        }

        // ─── END QUEUE ───
        else if (commandName === 'endqueue') {
            if (!isTester(interaction.member)) {
                return interaction.reply({ content: '❌ Only testers can end queues!', ephemeral: true });
            }

            const queue = activeQueues.get(interaction.guild.id);
            if (!queue) {
                return interaction.reply({ content: '❌ No active queue to end!', ephemeral: true });
            }

            // Remove in-test role from current player
            const match = activeMatches.get(interaction.guild.id);
            if (match) {
                try {
                    const player = await interaction.guild.members.fetch(match.playerId);
                    const intestRole = REGIONS[match.region].intest;
                    if (player && intestRole) {
                        await player.roles.remove(intestRole);
                    }
                } catch (err) {
                    console.log('Could not remove in-test role:', err.message);
                }
                activeMatches.delete(interaction.guild.id);
            }

            // Disable queue buttons
            try {
                const channel = await client.channels.fetch(queue.channelId);
                const message = await channel.messages.fetch(queue.messageId);
                
                const disabledRow = new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId(`join_queue_${queue.region}`).setLabel('Closed').setStyle(ButtonStyle.Secondary).setDisabled(true),
                    new ButtonBuilder().setCustomId(`leave_queue_${queue.region}`).setLabel('Closed').setStyle(ButtonStyle.Secondary).setDisabled(true)
                );

                const endedEmbed = EmbedBuilder.from(message.embeds[0])
                    .setColor(0xFF0000)
                    .spliceFields(1, 1, { name: '🔴 Status', value: 'Closed', inline: true });

                await message.edit({ embeds: [endedEmbed], components: [disabledRow] });
            } catch (err) {
                console.log('Could not update queue message:', err.message);
            }

            // Final roster
            const tested = queue.members.slice(0, queue.processedCount);
            const untested = queue.members.slice(queue.processedCount);

            const rosterEmbed = new EmbedBuilder()
                .setTitle(`📋 ${queue.region} Final Queue Report`)
                .setColor(0x0099FF)
                .addFields(
                    { 
                        name: `✅ Tested (${tested.length})`, 
                        value: tested.length > 0 ? tested.map((id, i) => `${i+1}. <@${id}>`).join('\n') : 'None', 
                        inline: true 
                    },
                    { 
                        name: `⏳ Not Tested (${untested.length})`, 
                        value: untested.length > 0 ? untested.map((id, i) => `${i+1}. <@${id}>`).join('\n') : 'None', 
                        inline: true 
                    }
                )
                .addFields(
                    { name: '👤 Host', value: `<@${queue.hostId}> (${queue.hostName})`, inline: false },
                    { name: '📊 Total', value: `${queue.members.length}`, inline: true },
                    { name: '⏱️ Duration', value: `${Math.round((Date.now() - queue.startedAt) / 60000)} min`, inline: true }
                )
                .setTimestamp();

            await interaction.reply({ embeds: [rosterEmbed] });
            activeQueues.delete(interaction.guild.id);
        }

        // ─── QUEUE INFO ───
        else if (commandName === 'queueinfo') {
            const queue = activeQueues.get(interaction.guild.id);
            if (!queue) {
                return interaction.reply({ content: '❌ No active queue currently!', ephemeral: true });
            }

            const match = activeMatches.get(interaction.guild.id);
            const memberList = queue.members.length > 0
                ? queue.members.map((id, index) => {
                    const status = index < queue.processedCount ? '✅' : (index === queue.processedCount && match ? '🟡' : '⏳');
                    return `${status} ${index + 1}. <@${id}>`;
                }).join('\n')
                : 'No players yet.';

            const spotsLeft = queue.maxPlayers ? Math.max(0, queue.maxPlayers - queue.members.length) : '∞';

            const infoEmbed = new EmbedBuilder()
                .setTitle(`📊 ${queue.region} Queue Status`)
                .setColor(0xFFA500)
                .addFields(
                    { name: '👤 Host', value: `${queue.hostName}`, inline: true },
                    { name: '📊 Players', value: `${queue.members.length}/${queue.maxPlayers || '∞'}`, inline: true },
                    { name: '🎯 Spots Left', value: `${spotsLeft}`, inline: true },
                    { name: '📋 Player List', value: memberList.substring(0, 1000) || 'Empty' }
                )
                .setTimestamp();

            await interaction.reply({ embeds: [infoEmbed], ephemeral: true });
        }

        // ═══════════════════════════════════════
        // MODERATION COMMANDS
        // ═══════════════════════════════════════

        else if (commandName === 'kick') {
            const user = interaction.options.getUser('user');
            const reason = interaction.options.getString('reason') || 'No reason provided';
            const member = interaction.guild.members.cache.get(user.id);

            if (!member) return interaction.reply({ content: '❌ User not found!', ephemeral: true });
            if (!member.kickable) return interaction.reply({ content: '❌ Cannot kick this user!', ephemeral: true });

            await member.kick(reason);
            const embed = new EmbedBuilder()
                .setTitle('👢 User Kicked')
                .setDescription(`**${user.tag}** has been kicked.`)
                .addFields({ name: 'Reason', value: reason })
                .setColor(0xFF0000)
                .setTimestamp();
            await interaction.reply({ embeds: [embed] });
        }

        else if (commandName === 'ban') {
            const user = interaction.options.getUser('user');
            const reason = interaction.options.getString('reason') || 'No reason provided';
            const days = interaction.options.getInteger('days') || 0;
            const member = interaction.guild.members.cache.get(user.id);

            if (!member) return interaction.reply({ content: '❌ User not found!', ephemeral: true });
            if (!member.bannable) return interaction.reply({ content: '❌ Cannot ban this user!', ephemeral: true });

            await member.ban({ deleteMessageDays: days, reason });
            const embed = new EmbedBuilder()
                .setTitle('🔨 User Banned')
                .setDescription(`**${user.tag}** has been banned.`)
                .addFields(
                    { name: 'Reason', value: reason, inline: true },
                    { name: 'Message Delete', value: `${days} days`, inline: true }
                )
                .setColor(0x8B0000)
                .setTimestamp();
            await interaction.reply({ embeds: [embed] });
        }

        else if (commandName === 'mute') {
            const user = interaction.options.getUser('user');
            const minutes = interaction.options.getInteger('minutes');
            const reason = interaction.options.getString('reason') || 'No reason provided';
            const member = interaction.guild.members.cache.get(user.id);

            if (!member) return interaction.reply({ content: '❌ User not found!', ephemeral: true });
            if (!member.moderatable) return interaction.reply({ content: '❌ Cannot timeout this user!', ephemeral: true });

            await member.timeout(minutes * 60 * 1000, reason);
            const embed = new EmbedBuilder()
                .setTitle('🔇 User Timed Out')
                .setDescription(`**${user.tag}** has been muted.`)
                .addFields(
                    { name: 'Duration', value: `${minutes} minutes`, inline: true },
                    { name: 'Reason', value: reason, inline: true }
                )
                .setColor(0xFFA500)
                .setTimestamp();
            await interaction.reply({ embeds: [embed] });
        }

        else if (commandName === 'unmute') {
            const user = interaction.options.getUser('user');
            const member = interaction.guild.members.cache.get(user.id);

            if (!member) return interaction.reply({ content: '❌ User not found!', ephemeral: true });
            await member.timeout(null);

            const embed = new EmbedBuilder()
                .setTitle('🔊 User Unmuted')
                .setDescription(`**${user.tag}** timeout removed.`)
                .setColor(0x00FF00)
                .setTimestamp();
            await interaction.reply({ embeds: [embed] });
        }

        else if (commandName === 'warn') {
            const user = interaction.options.getUser('user');
            const reason = interaction.options.getString('reason');

            const embed = new EmbedBuilder()
                .setTitle('⚠️ Warning Issued')
                .setDescription(`**${user.tag}** has been warned by ${interaction.user.tag}.`)
                .addFields({ name: 'Reason', value: reason })
                .setColor(0xFFFF00)
                .setTimestamp();

            await interaction.reply({ embeds: [embed] });
            
            try {
                await user.send({
                    embeds: [new EmbedBuilder()
                        .setTitle('⚠️ You received a warning')
                        .setDescription(`**Server:** ${interaction.guild.name}\n**Reason:** ${reason}\n**By:** ${interaction.user.tag}`)
                        .setColor(0xFFFF00)]
                });
            } catch {
                // DMs closed
            }
        }

        else if (commandName === 'purge') {
            const amount = interaction.options.getInteger('amount');
            const messages = await interaction.channel.messages.fetch({ limit: amount });
            await interaction.channel.bulkDelete(messages, true);

            const embed = new EmbedBuilder()
                .setTitle('🗑️ Messages Purged')
                .setDescription(`Deleted **${messages.size}** messages.`)
                .setColor(0x00FF00)
                .setTimestamp();

            const reply = await interaction.reply({ embeds: [embed], fetchReply: true });
            setTimeout(() => reply.delete().catch(() => {}), 5000);
        }

        else if (commandName === 'userinfo') {
            const user = interaction.options.getUser('user') || interaction.user;
            const member = interaction.guild.members.cache.get(user.id);

            const embed = new EmbedBuilder()
                .setTitle(`👤 ${user.tag}`)
                .setThumbnail(user.displayAvatarURL({ dynamic: true }))
                .addFields(
                    { name: 'ID', value: user.id, inline: true },
                    { name: 'Created', value: `<t:${Math.floor(user.createdTimestamp / 1000)}:R>`, inline: true },
                    { name: 'Joined', value: member ? `<t:${Math.floor(member.joinedTimestamp / 1000)}:R>` : 'N/A', inline: true },
                    { name: 'Roles', value: member ? `${member.roles.cache.size - 1} roles` : 'N/A', inline: true }
                )
                .setColor(member?.displayHexColor || 0x0099FF)
                .setTimestamp();

            await interaction.reply({ embeds: [embed] });
        }

        else if (commandName === 'serverinfo') {
            const guild = interaction.guild;

            const embed = new EmbedBuilder()
                .setTitle(`🏰 ${guild.name}`)
                .setThumbnail(guild.iconURL({ dynamic: true }))
                .addFields(
                    { name: 'Owner', value: `<@${guild.ownerId}>`, inline: true },
                    { name: 'Members', value: `${guild.memberCount}`, inline: true },
                    { name: 'Created', value: `<t:${Math.floor(guild.createdTimestamp / 1000)}:R>`, inline: true },
                    { name: 'Channels', value: `${guild.channels.cache.size}`, inline: true },
                    { name: 'Roles', value: `${guild.roles.cache.size}`, inline: true },
                    { name: 'Boosts', value: `${guild.premiumSubscriptionCount || 0} (Level ${guild.premiumTier})`, inline: true }
                )
                .setColor(0x7289DA)
                .setTimestamp();

            await interaction.reply({ embeds: [embed] });
        }
    }

    // ─── BUTTON INTERACTIONS ───
    if (interaction.isButton()) {
        const customId = interaction.customId;

        // ═══════════════════════════════════════
        // WAITLIST SIGNUP BUTTONS
        // ═══════════════════════════════════════

        if (customId.startsWith('signup_')) {
            const region = customId.replace('signup_', '').toUpperCase();
            const config = REGIONS[region];
            
            if (!config) {
                return interaction.reply({ content: '❌ Invalid region!', ephemeral: true });
            }

            // Remove other waitlist roles first
            for (const [r, c] of Object.entries(REGIONS)) {
                if (r !== region && interaction.member.roles.cache.has(c.waitlist)) {
                    await interaction.member.roles.remove(c.waitlist).catch(() => {});
                }
            }

            // Add selected waitlist role
            if (interaction.member.roles.cache.has(config.waitlist)) {
                await interaction.member.roles.remove(config.waitlist);
                return interaction.reply({ content: `❌ Removed from **${region}** waitlist.`, ephemeral: true });
            } else {
                await interaction.member.roles.add(config.waitlist);
                return interaction.reply({ content: `✅ Added to **${region}** waitlist! You will be pinged when a ${region} queue starts.`, ephemeral: true });
            }
        }

        // ═══════════════════════════════════════
        // QUEUE JOIN/LEAVE BUTTONS
        // ═══════════════════════════════════════

        else if (customId.startsWith('join_queue_')) {
            const region = customId.replace('join_queue_', '');
            const queue = activeQueues.get(interaction.guild.id);

            if (!queue) {
                return interaction.reply({ content: '❌ This queue is no longer active!', ephemeral: true });
            }

            if (queue.region !== region) {
                return interaction.reply({ content: `❌ This is a **${queue.region}** queue! You joined the wrong one.`, ephemeral: true });
            }

            // Check if user has the correct waitlist role
            const regionConfig = REGIONS[region];
            if (!interaction.member.roles.cache.has(regionConfig.waitlist)) {
                return interaction.reply({ 
                    content: `❌ You need the **${region} Waitlist** role to join! Sign up in <#${process.env.REQUEST_TEST_CHANNEL_ID}>.`, 
                    ephemeral: true 
                });
            }

            if (queue.members.includes(interaction.user.id)) {
                return interaction.reply({ content: '❌ You are already in the queue!', ephemeral: true });
            }

            if (queue.maxPlayers && queue.members.length >= queue.maxPlayers) {
                return interaction.reply({ content: '❌ Queue is **FULL**! No more spots available.', ephemeral: true });
            }

            queue.members.push(interaction.user.id);
            const isNowFull = queue.maxPlayers && queue.members.length >= queue.maxPlayers;

            // Update embed
            try {
                const channel = await client.channels.fetch(queue.channelId);
                const message = await channel.messages.fetch(queue.messageId);
                const maxDisplay = queue.maxPlayers || '∞';
                
                const updatedEmbed = EmbedBuilder.from(message.embeds[0])
                    .spliceFields(0, 1, { name: '📊 Players', value: `${queue.members.length}/${maxDisplay}`, inline: true });

                if (isNowFull) {
                    updatedEmbed.spliceFields(1, 1, { name: '🔴 Status', value: 'FULL', inline: true });
                }

                await message.edit({ embeds: [updatedEmbed] });

                if (isNowFull) {
                    const disabledJoin = new ButtonBuilder()
                        .setCustomId(`join_queue_${region}`)
                        .setLabel('Queue Full')
                        .setStyle(ButtonStyle.Secondary)
                        .setDisabled(true);

                    const leaveButton = new ButtonBuilder()
                        .setCustomId(`leave_queue_${region}`)
                        .setLabel('Leave Queue')
                        .setStyle(ButtonStyle.Danger)
                        .setEmoji('🚪');

                    const row = new ActionRowBuilder().addComponents(disabledJoin, leaveButton);
                    await message.edit({ components: [row] });
                }
            } catch (err) {
                console.log('Could not update queue message:', err.message);
            }

            const positionMsg = isNowFull 
                ? `✅ You joined! Queue is now **FULL**!` 
                : `✅ You joined the **${region}** queue! Position: **#${queue.members.length}**`;

            await interaction.reply({ content: positionMsg, ephemeral: true });
        }

        else if (customId.startsWith('leave_queue_')) {
            const region = customId.replace('leave_queue_', '');
            const queue = activeQueues.get(interaction.guild.id);

            if (!queue) {
                return interaction.reply({ content: '❌ This queue is no longer active!', ephemeral: true });
            }

            const index = queue.members.indexOf(interaction.user.id);
            if (index === -1) {
                return interaction.reply({ content: '❌ You are not in the queue!', ephemeral: true });
            }

            // Adjust processed count if leaving player was before current
            if (index < queue.processedCount) {
                queue.processedCount--;
            }

            queue.members.splice(index, 1);
            const wasFull = queue.maxPlayers && queue.members.length + 1 >= queue.maxPlayers;

            // Update embed
            try {
                const channel = await client.channels.fetch(queue.channelId);
                const message = await channel.messages.fetch(queue.messageId);
                const maxDisplay = queue.maxPlayers || '∞';
                
                const updatedEmbed = EmbedBuilder.from(message.embeds[0])
                    .spliceFields(0, 1, { name: '📊 Players', value: `${queue.members.length}/${maxDisplay}`, inline: true })
                    .spliceFields(1, 1, { name: '🟢 Status', value: 'Open', inline: true });

                await message.edit({ embeds: [updatedEmbed] });

                if (wasFull) {
                    const joinButton = new ButtonBuilder()
                        .setCustomId(`join_queue_${region}`)
                        .setLabel('Join Queue')
                        .setStyle(ButtonStyle.Success)
                        .setEmoji('⚔️')
                        .setDisabled(false);

                    const leaveButton = new ButtonBuilder()
                        .setCustomId(`leave_queue_${region}`)
                        .setLabel('Leave Queue')
                        .setStyle(ButtonStyle.Danger)
                        .setEmoji('🚪');

                    const row = new ActionRowBuilder().addComponents(joinButton, leaveButton);
                    await message.edit({ components: [row] });
                }
            } catch (err) {
                console.log('Could not update queue message:', err.message);
            }

            await interaction.reply({ content: '✅ You left the queue.', ephemeral: true });
        }
    }
});

// ==================== ERROR HANDLING ====================

client.on('error', (error) => {
    console.error('Discord client error:', error);
});

process.on('unhandledRejection', (error) => {
    console.error('Unhandled promise rejection:', error);
});

// ==================== LOGIN ====================

client.login(process.env.DISCORD_TOKEN);