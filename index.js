import { Client, Events, GatewayIntentBits, ActivityType, ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags } from 'discord.js';
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync } from "node:fs";
import { sha256sum, validateCredentials, validateURL, url256sum } from "./utils/hash.js";
import { Jetstream, websocketTransport } from '@bsky/jetstream';
import { AtpAgent, RichText } from '@atproto/api';
import generateDiffFile from "./utils/diff.js";
import screenshot from "./utils/screenshot.js";
import { createServer } from "node:http";
import { diff } from 'deep-object-diff';
import posts from './utils/posts.js';
import Logger from "./utils/log.js";
import { Server } from "socket.io";
import * as cheerio from "cheerio";
import express from "express";
import Emusks from "emusks";
import axios from "axios";

// essentials
const readJson = path => existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
const { version } = readJson("package.json");
const config = readJson("config.json");
const state = { newsletters: null, pages: {}, twitter: {}, bskyCursor: null, messages: {}, queue: [], manualQueue: [], ...readJson("state.json") };
const session = { start: new Date().toISOString(), lastCheck: null, checks: { newsletters: 0, pages: 0, twitter: 0 }, errors: { newsletters: 0, pages: 0, twitter: 0, bluesky: 0, others: 0 }, timeouts: { newsletters: config.defaultTimeouts?.newsletters ?? 30000, pages: config.defaultTimeouts?.pages ?? 30000, twitter: config.defaultTimeouts?.twitter ?? 60000 }, version };
const app = express();
const server = createServer(app);
const io = new Server(server);
const saveState = () => {
    io.emit("STATE", state);
    writeFileSync("state.json", JSON.stringify(state, null, 2));
};
const parseError = error => error ? (({ message, stack }) => ({ message, stack }))(error) : error;
const logger = new Logger({
    maxLogs: config.maxLogs || 100,
    logFile: `./logs/${session.start.replace(/[:.]/g, "_")}.log`,
    categories: ["OTHERS", "SCREENSHOT", "DISCORD", "POSTS", "NEWSLETTERS", "PAGES", "TWITTER", "BSKY"],
    onUpdate: (log) => io.emit("LOG", { ...log, error: parseError(log.error) })
});
const screenshotLog = (data, error) => logger.log(data, { error, cat: 1 });
const sleep = (s) => new Promise(resolve => setTimeout(resolve, s * 1000));

// discord
const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers] });
const channelCache = new Map();
const getChannel = async (id) => {
    if (channelCache.has(id)) return channelCache.get(id);
    const channel = await client.channels.fetch(id);
    channelCache.set(id, channel);
    return channel;
};
client.on(Events.ClientReady, async () => {
    try {
        logger.log(`Logged into Discord as ${client.user.tag}!`, { cat: 2 });
        client.user.setActivity('stalking Toby Fox 👀', { type: ActivityType.Watching });
        const channel = await getChannel(config.channels.info);
        const messageExists = async (id, label) => {
            if (!id) return false;
            try {
                return Boolean(await channel.messages.fetch(id));
            } catch (error) {
                logger.log(`${label || id} message no longer exists`, { error, cat: 2 });
                session.errors.others++;
                return false;
            };
        };
        // pages message
        const makePagesMessage = !(await messageExists(state.messages.pages, "Pages"));
        if (makePagesMessage) {
            const pageList = config.pages.map(page => `[${page.name}](<${page.url}>)`);
            const message = await channel.send({ content: `# tracked pages:\n- ${pageList.join("\n- ")}` });
            state.messages.pages = message.id;
            logger.log(`Made pages message (ID: ${message.id})`, { cat: 2 });
        };

        // roles message
        const makeRolesMessage = !(await messageExists(state.messages.role, "Roles"));
        if (makeRolesMessage) {
            const roleList = [];
            const rows = [new ActionRowBuilder()];
            let rowIndex = 0;
            for (const role in config.roles) {
                const [id, emoji, description, uponJoin, label] = config.roles[role];
                roleList.push(`**${emoji} <@&${id}>:** ${description}`);
                if (rows[rowIndex].components.length >= 5) {
                    rows.push(new ActionRowBuilder());
                    rowIndex++;
                };
                const button = new ButtonBuilder()
                    .setCustomId(role)
                    .setLabel(label)
                    .setEmoji(emoji)
                    .setStyle(uponJoin ? ButtonStyle.Success : ButtonStyle.Primary);
                rows[rowIndex].addComponents(button);
            };
            const message = await channel.send({ content: `# notification roles:\n- ${roleList.join("\n- ")}\n-# upon joining the server, you automatically receive the roles in the green buttons, feel free to change anything!`, components: rows });
            state.messages.role = message.id;
            logger.log(`Made roles message (ID: ${message.id})`, { cat: 2 });
        };

        if (makePagesMessage || makeRolesMessage) saveState();
    } catch (error) {
        logger.log("Failed to start Discord bot", { error, cat: 2 });
        session.errors.others++;
    };
});
client.on(Events.GuildMemberAdd, async member => {
    try {
        const channel = await getChannel(config.channels.logs);
        const embed = new EmbedBuilder()
            .setColor(0x40ff40)
            .setDescription(`<@${member.id}> (\`${member.id}\`) joined!`);
        await channel.send({ embeds: [embed] });
        await member.roles.add(Object.values(config.roles).filter(r => r[3]).map(r => r[0]), "joined");
    } catch (error) {
        logger.log("Failed to log user joining", { error, cat: 2 });
        session.errors.others++;
    };
});
client.on(Events.GuildMemberRemove, async member => {
    try {
        const channel = await getChannel(config.channels.logs);
        const embed = new EmbedBuilder()
            .setColor(0xff4040)
            .setDescription(`**${member.user.username}** (\`${member.id}\`) left.`);
        await channel.send({ embeds: [embed] });
    } catch (error) {
        logger.log("Failed to log user leaving", { error, cat: 2 });
        session.errors.others++;
    };
});
client.on(Events.InteractionCreate, async interaction => {
    try {
        if (!interaction.isButton()) return;
        const role = interaction.customId;
        if (!config.roles[role]) return;
        const [roleId, _] = config.roles[role];
        const member = interaction.member;
        if (member.roles.cache.has(roleId)) {
            await member.roles.remove(roleId, "requested");
            const embed = new EmbedBuilder()
                .setColor(0xff4040)
                .setDescription(`<@&${roleId}> removed!`);
            await interaction.reply({ embeds: [embed], flags: [MessageFlags.Ephemeral] });
        } else {
            await member.roles.add(roleId, "requested");
            const embed = new EmbedBuilder()
                .setColor(0x40ff40)
                .setDescription(`<@&${roleId}> added!`);
            await interaction.reply({ embeds: [embed], flags: [MessageFlags.Ephemeral] });
        };
    } catch (error) {
        logger.log("Failed to add/remove role", { error, cat: 2 });
        session.errors.others++;
    };
});

// socials
const twitter = new Emusks();
const bsky = new AtpAgent({ service: 'https://bsky.social' });
let runningHandler = null;
const postHandler = async () => {
    while (state.queue.length > 0) {
        logger.log(`Queue size: ${state.queue.length}`, { cat: 3 });
        const { content, media, socials } = state.queue.shift();
        const image = (media?.path && existsSync(media.path)) ? readFileSync(media.path) : undefined;
        let toPush = undefined;
        if (socials.includes("twitter")) {
            try {
                const mediaIds = [];
                if (image) {
                    const twitterMedia = await twitter.media.create(image, { alt_text: media.text });
                    mediaIds.push(twitterMedia.media_id);
                };
                const response = await twitter.tweets.create(content, { mediaIds });
                logger.log(`Tweeted! (ID: ${response.id})`, { cat: 3 });
            } catch (error) {
                logger.log("Failed to tweet", { error, cat: 3 });
                if (!toPush) toPush = { content, media, socials: ["twitter"] };
                else toPush.socials.push("twitter");
                session.errors.others++;
            };
        };
        if (socials.includes("bsky")) {
            try {
                const rt = new RichText({ text: content, });
                await rt.detectFacets(bsky);
                const record = {
                    text: rt.text,
                    facets: rt.facets
                };
                if (image) {
                    const upload = await bsky.uploadBlob(image, { encoding: "image/png" });
                    record.embed = {
                        $type: 'app.bsky.embed.images',
                        images: [{ image: upload.data.blob, alt: media?.text ?? "" }]
                    };
                };
                const response = await bsky.post(record);
                logger.log(`Posted to Bluesky! (URI: ${response.uri})`, { cat: 3 });
            } catch (error) {
                logger.log("Failed to post to Bluesky", { error, cat: 3 });
                if (!toPush) toPush = { content, media, socials: ["bsky"] };
                else toPush.socials.push("bsky");
                session.errors.others++;
            };
        };
        if (toPush) state.queue.push(toPush);
        saveState();
        await sleep(60);
    };
    logger.log(`Queue empty!`, { cat: 3 });
    runningHandler = null;
};
const post = (content, media, socials = ["twitter", "bsky"]) => {
    state.queue.push({ content, media, socials });
    saveState();
    if (!runningHandler) runningHandler = postHandler();
};

// checkers
const bannerCache = new Map();
const replaceUndefined = (obj) => {
    Object.keys(obj).forEach(key => {
        if (obj[key] === undefined) obj[key] = null;
        else if (typeof obj[key] === 'object' && obj[key] !== null) replaceUndefined(obj[key]);
    });
    return obj;
};
const checkers = {
    newsletters: async () => {
        try {
            const newslettersURL = "https://toby.fangamer.com";
            const newslettersPage = await axios.get(`${newslettersURL}/newsletters`);
            const $ = cheerio.load(newslettersPage.data);
            const articles = $("#articles").children().get().reverse();
            const firstCheck = state.newsletters == null;
            if (firstCheck) {
                state.newsletters = [];
                for (let i = 0; i < articles.length - 1; i++) state.newsletters.push(articles[i].attribs['href']);
                saveState();
            };
            for (const article of articles) {
                const href = article.attribs['href'];
                if (!state.newsletters.includes(href)) {
                    const url = `${newslettersURL}${href}`;
                    const [title, description] = $(article).text().split('\n').map(s => s.trim()).filter(Boolean);
                    logger.log(`New newsletter! ${url}\n    ${title}\n    ${description}`, { cat: 4 });
                    const newsletterScreenshot = await screenshot(url, { filename: href.split("/").filter(Boolean).at(-1), width: 720, height: 720, progress: screenshotLog });
                    const { discord, socials } = posts.newsletter({ firstCheck, url, title, description, image: newsletterScreenshot });
                    const channel = await getChannel(config.channels.newsletters);
                    const msg = await channel.send({ content: `-# ||<@&${config.roles.newsletters[0]}>||`, ...discord });
                    msg.crosspost().catch(() => { });
                    post(...socials);
                    state.newsletters.push(href);
                    saveState();
                };
            };
            session.checks.newsletters++;
        } catch (error) {
            logger.log("Error checking newsletters", { error, cat: 4 });
            session.errors.newsletters++;
        };
    },

    pages: async () => {
        try {
            mkdirSync("./pages/", { recursive: true });
            const extractBody = (html) => {
                if (!html) return null;
                try {
                    const $ = cheerio.load(html);
                    $('script, style, noscript').remove();
                    return $('body').html()?.trim() || null;
                } catch {
                    return null;
                };
            };
            for (const { url, name, settings } of config.pages) {
                try {
                    const page = await axios.get(url).then(r => r.data);
                    const pageSha256 = sha256sum(page);
                    const cachePath = `./pages/${pageSha256}`;
                    if (!existsSync(cachePath)) writeFileSync(cachePath, page);
                    const firstCheck = state.pages[url] == null;
                    if (pageSha256 !== state.pages[url]) {
                        logger.log(`Page ${name} updated! (${state.pages[url]} > ${pageSha256})`, { cat: 5 });
                        const oldPath = `./pages/${state.pages[url]}`;
                        const oldPage = (!firstCheck && existsSync(oldPath)) ? readFileSync(oldPath, "utf8") : null;
                        let diffUuid = null;
                        if (oldPage) {
                            diffUuid = generateDiffFile(oldPage, page, "index.html", {
                                url,
                                oldHash: state.pages[url],
                                newHash: pageSha256,
                                timestamp: new Date().toISOString()
                            });
                            logger.log(`[${url}] Diff: https://deltastalkers.fyi/diff/?id=${diffUuid}`, { cat: 5 });
                        };
                        const oldBody = extractBody(oldPage);
                        const newBody = extractBody(page);
                        const bodyChanged = (!oldBody || !newBody) ? true : (oldBody !== newBody);
                        const screenshotPath = await screenshot(url, { progress: screenshotLog, ...settings });
                        const { discord, socials } = posts.page({ firstCheck, url, name, diffUuid, image: screenshotPath });
                        const channel = await getChannel(config.channels.pages);
                        const message = await channel.send({ content: `-# ||<@&${config.roles.pages[0]}>||`, ...discord });
                        if (firstCheck || bodyChanged) {
                            if (!firstCheck) logger.log(`Body of ${name} updated!`, { cat: 5 });
                            message.crosspost().catch(() => { });
                            post(...socials);
                        } else {
                            logger.log(`Body of ${name} didn't update. Please manually approve the post.`, { cat: 5 });
                            const postObj = { content: socials[0], media: socials[1], socials: ["twitter", "bsky"], name, url, diff: diffUuid, timestamp: Date.now() };
                            state.manualQueue.push(postObj);
                            getChannel(config.channels.others).then(channel => channel.send({ content: `**[${name}](<${url}>) updated, but HTML body is unchanged.**\n[View changes (diff)](https://deltastalkers.fyi/diff/?id=${diffUuid})\n-# ||<@&${config.roles.others[0]}>||` })).catch(() => { });
                        };
                        state.pages[url] = pageSha256;
                        saveState();
                    };
                } catch (error) {
                    logger.log(`Error checking page ${name}`, { error, cat: 5 });
                    session.errors.pages++;
                };
            };
            session.checks.pages++;
        } catch (error) {
            logger.log("Error checking pages", { error, cat: 5 });
            session.errors.pages++;
        };
    },

    twitter: async () => {
        try {
            const cookies = [{ name: 'auth_token', value: process.env.TWITTER_AUTH, domain: '.x.com', path: '/', httpOnly: true, secure: true, sameSite: 'None' }, { name: "night_mode", value: "2", domain: ".x.com", path: "/" }];
            let ratelimited = false;
            for (const account in config.twitter) {
                if (!state.twitter[account]) state.twitter[account] = { profile: null, tweets: null };

                try {
                    const { tweets = [] } = (await twitter.users.replies(account)) || {};
                    const validateTweet = tweet => tweet.retweeting == null && String(tweet.user?.id) === account && Date.now() - new Date(tweet.created_at).getTime() < config.maxAge * 1000;
                    const firstTweetCheck = state.twitter[account].tweets == null;
                    if (firstTweetCheck) {
                        state.twitter[account].tweets = [];
                        const matching = tweets.filter(validateTweet);
                        if (matching.length > 1) {
                            state.twitter[account].tweets.push(...matching.slice(1).map(t => t.id));
                            saveState();
                        };
                    };
                    for (let i = tweets.length - 1; i >= 0; i--) {
                        const tweet = tweets[i];
                        if (validateTweet(tweet) && !state.twitter[account].tweets.includes(tweet.id)) {
                            const url = `https://x.com/i/status/${tweet.id}`;
                            logger.log(`New tweet by ${config.twitter[account]}! ${url}`, { cat: 6 });
                            const tweetScreenshot = await screenshot(url, { progress: screenshotLog, element: 'article[data-testid="tweet"]', cookies });
                            const { discord, socials } = posts.twitterPost({ firstTweetCheck, name: config.twitter[account], url, image: tweetScreenshot, text: tweet.text });
                            const channel = await getChannel(config.channels.twitter);
                            const message = await channel.send({ content: `-# ||<@&${config.roles.twitter[0]}>||`, ...discord });
                            message.crosspost().catch(() => { });
                            post(...socials, ["bsky"]);
                            twitter.tweets.retweet(tweet.id).catch(error => {
                                if (error.message.includes("You have already retweeted this Tweet.")) return;
                                logger.log(`Error retweeting tweet ${tweet.id} by ${config.twitter[account]}`, { error, cat: 6 });
                                session.errors.twitter++;
                            });
                            state.twitter[account].tweets.push(tweet.id);
                            saveState();
                        };
                    };
                } catch (error) {
                    if (error.message.includes("HTTP 429")) {
                        ratelimited = true;
                        break;
                    } else {
                        logger.log(`Error checking ${config.twitter[account]}'s Tweets`, { error, cat: 6 });
                        session.errors.twitter++;
                    };
                };

                try {
                    const profile = await twitter.users.get(account);
                    const profileInfo = replaceUndefined((({ name, username, description, banner, url, location, birthdate, profile_picture }) => ({ name, username, description, banner, url, location, birthdate, profile_picture }))(profile));
                    if (!profileInfo.banner) profileInfo.banner = null;
                    else if (validateURL(profileInfo.banner)) {
                        try {
                            const cached = bannerCache.get(profileInfo.banner);
                            const bannerSha256 = cached ?? await url256sum(profileInfo.banner);
                            bannerCache.set(profileInfo.banner, bannerSha256);
                            profileInfo.banner = bannerSha256;
                        } catch (error) {
                            logger.log(`Failed to fetch banner for ${config.twitter[account]}: ${profileInfo.banner}`, { error, cat: 6 });
                            profileInfo.banner = state.twitter[account].profile?.banner || null;
                        };
                    };
                    if (!profileInfo.username) throw new Error(`Invalid profile: ${JSON.stringify(profile)}`);
                    const firstProfileCheck = state.twitter[account].profile == null;
                    if (firstProfileCheck) state.twitter[account].profile = {};
                    const changes = diff(state.twitter[account].profile, profileInfo);
                    if (Object.keys(changes).length > 0) {
                        logger.log(`${config.twitter[account]}'s Twitter profile ${firstProfileCheck ? "initial sync" : `updated! (${Object.keys(changes).join(", ")})`}\n${JSON.stringify(changes)}`, { cat: 6 });
                        const url = `https://x.com/${profileInfo.username}`;
                        const profileScreenshot = await screenshot(url, { progress: screenshotLog, element: 'div:has(> div > [data-testid="UserName"])', cookies });
                        const { discord, socials } = posts.twitterProfile({ name: config.twitter[account], firstProfileCheck, url, image: profileScreenshot });
                        const channel = await getChannel(config.channels.twitter);
                        const message = await channel.send({ content: `-# ||<@&${config.roles.twitter[0]}>||`, ...discord });
                        message.crosspost().catch(() => { });
                        post(...socials);
                        state.twitter[account].profile = profileInfo;
                        saveState();
                    };
                } catch (error) {
                    if (error.message.includes("HTTP 429")) {
                        ratelimited = true;
                        break;
                    } else {
                        logger.log(`Error checking Twitter profile for ${config.twitter[account]}`, { error, cat: 6 });
                        session.errors.twitter++;
                    };
                };
            };
            session.checks.twitter++;
            if (!ratelimited) session.timeouts.twitter = config.defaultTimeouts?.twitter ?? 60000;
            else session.timeouts.twitter = Math.min(session.timeouts.twitter + 30000, (config.defaultTimeouts?.twitter ?? 60000) * 3);
        } catch (error) {
            logger.log(`Error checking Twitter`, { error, cat: 6 });
            session.errors.twitter++;
        };
    }
};

// bluesky
const jetstream = new Jetstream('https://jetstream.us-east.bsky.network');
const liveTransport = websocketTransport({
    idleTimeoutMs: false,
    onConnect: () => logger.log("Connected to Bluesky Jetstream!", { cat: 7 }),
    onDisconnect: () => logger.log("Disconnected from Bluesky Jetstream!", { warning: true, cat: 7 }),
    onReconnect: (error, { attempt }) => logger.log(`Reconnecting to Jetstream (attempt ${attempt + 1})...`, { warning: true, error, cat: 7 })
});
const handleCache = new Map();
const getHandle = async (did) => {
    if (handleCache.has(did)) return handleCache.get(did);
    const { data: { handle } } = await bsky.getProfile({ actor: did });
    handleCache.set(did, handle);
    return handle;
};
const bskyCollections = {
    "app.bsky.feed.like": { "create": "liked", "delete": "unliked" },
    "app.bsky.feed.repost": { "create": "reposted", "delete": "unreposted" },
    "app.bsky.graph.follow": { "create": "followed", "delete": "unfollowed" },
    "app.bsky.graph.block": { "create": "blocked", "delete": "unblocked" },
    "app.bsky.feed.post": { "delete": "deleted a post" }
};
const runBluesky = async () => {
    try {
        const evalme = async (page) => {
            await page.goto('https://bsky.app/');
            await page.evaluate((ACCOUNT) => localStorage.setItem('BSKY_STORAGE', JSON.stringify({ colorMode: "dark", darkTheme: "dark", session: { accounts: [ACCOUNT], currentAccount: ACCOUNT }, reminders: {}, languagePrefs: { primaryLanguage: "en", contentLanguages: ["en"], postLanguage: "en", postLanguageHistory: ["en"], appLanguage: "en" }, requireAltTextEnabled: false, largeAltBadgeEnabled: false, externalEmbeds: {}, mutedThreads: [], invites: { copiedInvites: [] }, onboarding: { step: "Home" }, hiddenPosts: [], pdsAddressHistory: [], disableHaptics: false, disableAutoplay: false, kawaii: false, hasCheckedForStarterPack: true, subtitlesEnabled: true, trendingDisabled: false, trendingVideoDisabled: false })), { service: "https://bsky.social/", signupQueued: false, pdsUrl: bsky.pdsUrl?.toString() || "https://fibercap.us-west.host.bsky.network/", isSelfHosted: false, ...bsky.session });
        };
        let handleQueue = Promise.resolve();
        while (true) {
            try {
                const stream = jetstream.live({
                    kinds: ["commit"],
                    dids: Object.keys(config.bsky),
                    liveTransport,
                    cursor: { load: () => state.bskyCursor ?? undefined },
                    onInfo: (info) => logger.log(`Jetstream info (${info.name}): ${info.message || ""}`, { cat: 7 }),
                    onError: (error) => {
                        logger.log("Jetstream error", { error, cat: 7 });
                        session.errors.bluesky++;
                    }
                });
                try {
                    for await (const evt of stream) handleQueue = handleQueue.then(async () => {
                        const account = config.bsky[evt.did];
                        try {
                            if ((evt.commit.collection === "app.bsky.actor.profile" && evt.commit.operation === "update") || evt.commit.collection === "app.bsky.actor.link") { // profile updates
                                logger.log(`Bluesky profile for ${account.name} updated!`, { cat: 7 });
                                const url = `https://bsky.app/profile/${account.handle}`;
                                const profileScreenshot = await screenshot(url, { progress: screenshotLog, element: 'div:has(> div > [data-testid="userBannerImage"])', evalme });
                                const { discord, socials } = posts.bskyProfile({ name: account.name, url, image: profileScreenshot });
                                const channel = await getChannel(config.channels.bluesky);
                                const message = await channel.send({ content: `-# ||<@&${config.roles.bluesky[0]}>||`, ...discord });
                                message.crosspost().catch(() => { });
                                post(...socials);
                            } else if (evt.commit.collection === "app.bsky.feed.post" && evt.commit.operation === "create") { // new posts
                                const url = `https://bsky.app/profile/${account.handle}/post/${evt.commit.rkey}`;
                                logger.log(`New Bluesky post by ${account.name}! ${url}`, { cat: 7 });
                                const postScreenshot = await screenshot(url, { progress: screenshotLog, element: `[data-testid="postThreadItem-by-${account.handle}"]`, evalme });
                                const { discord, socials } = posts.bskyPost({ name: account.name, url, image: postScreenshot, text: evt.commit.record?.text });
                                const channel = await getChannel(config.channels.bluesky);
                                const message = await channel.send({ content: `-# ||<@&${config.roles.bluesky[0]}>||`, ...discord });
                                message.crosspost().catch(() => { });
                                post(...socials, ["twitter"]);
                                bsky.repost(`at://${evt.did}/${evt.commit.collection}/${evt.commit.rkey}`, evt.commit.cid).catch(error => {
                                    logger.log(`Error reposting Bluesky post by ${account.name}`, { error, cat: 7 });
                                    session.errors.bluesky++;
                                });
                            } else {
                                const relatedSubject = await (async () => {
                                    const subject = evt.commit.record?.subject;
                                    if (!subject) return null;
                                    if (typeof subject === "string") { // profile
                                        try {
                                            const handle = await getHandle(subject);
                                            return `https://bsky.app/profile/${handle}`;
                                        } catch (error) {
                                            logger.log(`Couldn't get subject's handle`, { error, cat: 7 });
                                            return null;
                                        };
                                    } else { // post
                                        const uri = subject.uri;
                                        if (!uri) return null;
                                        const [_, did, type, record] = uri.split("/").filter(Boolean);
                                        if (type !== "app.bsky.feed.post") return null;
                                        try {
                                            const handle = await getHandle(did);
                                            return `https://bsky.app/profile/${handle}/post/${record}`;
                                        } catch (error) {
                                            logger.log(`Couldn't get post's handle`, { error, cat: 7 });
                                            return null;
                                        };
                                    };
                                })();
                                const action = bskyCollections[evt.commit.collection]?.[evt.commit.operation];
                                logger.log(`Uncaught Jetstream event for ${account.name}:\n${JSON.stringify(evt)}`, { cat: 7 });
                                getChannel(config.channels.others).then(channel => channel.send(posts.discordLog(`**${account.name}** ${action ? action : "uncaught Jetstream event"}${relatedSubject ? `: ${relatedSubject}` : ""}\n-# ||<@&${config.roles.others[0]}>||`, evt))).catch(() => { });
                            };
                            state.bskyCursor = evt.seq;
                            saveState();
                        } catch (error) {
                            logger.log(`Error handling Jetstream event for ${account?.name}:\n${JSON.stringify(evt)}`, { error, cat: 7 });
                            session.errors.bluesky++;
                        };
                    });
                } finally {
                    await handleQueue;
                };
                logger.log("Jetstream ended unexpectedly, restarting...", { cat: 7 });
            } catch (error) {
                const likelyOldCursor = error?.status === 400 && state.bskyCursor != null;
                if (likelyOldCursor) {
                    state.bskyCursor = null;
                    saveState();
                };
                logger.log(`Fatal error in Jetstream loop${likelyOldCursor ? " (likely old cursor)" : ""}, restarting in 10s`, { error, cat: 7 });
                session.errors.bluesky++;
            };
            await sleep(10);
        };
    } catch (error) {
        logger.log("Error on Bluesky thread", { error, cat: 7 });
        session.errors.bluesky++;
        runBluesky();
    };
};

// server
const attemptLog = {};
const authenticate = (authHeader) => {
    if (!authHeader || !authHeader.startsWith('Basic ')) return false;
    const credentials = Buffer.from(authHeader.split(' ')[1], 'base64').toString('utf-8');
    return validateCredentials(credentials, `${process.env.USERNAME ?? ""}:${process.env.PASSWORD ?? ""}`);
};

app.get("/health", (_, res) => res.sendStatus(200));
app.use((req, res, next) => {
    if (authenticate(req.headers.authorization)) return next();
    res.setHeader('WWW-Authenticate', 'Basic realm="Secure Area"');
    const ip = req.headers['cf-connecting-ip'] || req.ip;
    const now = Date.now();
    if (!attemptLog[ip]) attemptLog[ip] = [];
    attemptLog[ip] = attemptLog[ip].filter(timestamp => (now - timestamp) < config.server.window * 1000);
    if (attemptLog[ip].length >= config.server.maxAttempts) return res.sendStatus(429);
    attemptLog[ip].push(now);
    return res.sendStatus(401);
});
io.use((sock, next) => next(authenticate(sock.handshake.headers.authorization) ? undefined : new Error("Unauthorized")));

app.use(express.static("public"));
for (const path of ["screenshots", "logs"]) {
    app.use(`/${path}`, express.static(path));
    app.get(`/${path}`, (_, res) => res.json(existsSync(`./${path}`) ? readdirSync(`./${path}`) : []));
};

const requestSafeLogs = (refresh = true) => ({ lastRead: logger.lastRead, logs: logger.logs.map(log => ({ ...log, error: parseError(log.error) })), refresh });
app.get("/static", (_, res) => res.json({ config, state, session, logs: requestSafeLogs() }));
io.on("connection", sock => {
    sock.emit("LOGS", requestSafeLogs());
    sock.emit("STATE", state);
    sock.emit("SESSION", session);
    sock.emit("CONFIG", config);
    sock.on("CLEAR_LOGS", () => {
        logger.logs.length = 0;
        io.emit("LOGS", requestSafeLogs());
    });
    sock.on("READ", () => {
        logger.read();
        io.emit("LOGS", requestSafeLogs(false));
    });
});

setInterval(() => {
    const now = Date.now();
    for (const ip in attemptLog) {
        attemptLog[ip] = attemptLog[ip].filter(timestamp => (now - timestamp) < config.server.window * 1000);
        if (attemptLog[ip].length === 0) delete attemptLog[ip];
    };
}, (config.server.window * 1000) / 2);

// initializer
const check = async (key) => {
    try {
        await checkers[key]();
    } catch (error) {
        logger.log("Error in check loop", { error });
        session.errors.others++;
    } finally {
        session.lastCheck = new Date().toISOString();
        io.emit("SESSION", session);
        setTimeout(() => check(key), session.timeouts[key]);
    };
};

(async () => {
    logger.log("Hello World!");
    const PORT = Number(process.env.PORT) || 1111; // WHETHER 11 HOURS OR 11 YEARS, DELTARUNE WILL BE WAITING.
    server.listen(PORT, () => logger.log(`Live on http://localhost:${PORT}`));
    await client.login(process.env.DISCORD_TOKEN);
    await twitter.login(process.env.TWITTER_AUTH);
    await bsky.login({ identifier: process.env.BSKY_HANDLE, password: process.env.BSKY_PASSWORD });
    if (state.queue.length > 0 && !runningHandler) runningHandler = postHandler();
    for (const key of ["newsletters", "pages", "twitter"]) check(key);
    runBluesky();
})();