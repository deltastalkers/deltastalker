import { EmbedBuilder, AttachmentBuilder } from "discord.js";
import { basename } from "node:path";
const message = ({ title, url, description, image, color }) => {
    const file = new AttachmentBuilder(image);
    const embed = new EmbedBuilder()
        .setTitle(title)
        .setColor(color)
        .setImage(`attachment://${basename(image)}`)
        .setTimestamp(Date.now())
        .setFooter({ text: "deltastalkers.fyi", iconURL: "https://deltastalkers.fyi/images/livetobyfeed.png" });
    if (url) embed.setURL(url);
    if (description) embed.setDescription(description);
    return { embeds: [embed], files: [file] };
};
const post = (title, url, between) => `${title} #deltarune${between ? `\n${between}` : ""}\n\n${url}`;
const lastOrNew = (firstCheck, text) => `${firstCheck ? "Last" : "New"} ${text}${firstCheck ? ":" : "!"}`;
export default {
    newsletter: ({ firstCheck, url, title, description, image }) => {
        const final = lastOrNew(firstCheck, "Toby Fox newsletter");
        return { socials: [post(final, url, `${title}\n${description}`), { path: image, text: `Screenshot of the Toby Fox newsletter "${title}"` }], discord: message({ title: final, description: `# [${title}](${url})\n${description}`, image, color: 0xffff00 }) };
    },
    comic: ({ firstCheck, url, name, image }) => {
        const final = lastOrNew(firstCheck, "Toby Fox comic");
        return { socials: [post(final, url, name), { path: image, text: `Screenshot of the Toby Fox comic "${name}"` }], discord: message({ title: final, description: `# [${name}](${url})`, image, color: 0xff8000 }) };
    },
    interview: ({ firstCheck, url, name, image }) => {
        const final = lastOrNew(firstCheck, "Toby Fox interview");
        return { socials: [post(final, url, name), { path: image, text: `Screenshot of the Toby Fox interview "${name}"` }], discord: message({ title: final, description: `# [${name}](${url})`, image, color: 0x80ff00 }) };
    },
    update: ({ firstCheck, url, title, description, image }) => {
        const final = lastOrNew(firstCheck, "Toby Fox update");
        return { socials: [post(final, url, `${title}\n${description}`), { path: image, text: `Screenshot of the Toby Fox update "${title}"` }], discord: message({ title: final, description: `# [${title}](${url})\n${description}`, image, color: 0xffff80 }) };
    },
    page: ({ firstCheck, url, name, image, diffUuid }) => {
        const final = `${name} ${firstCheck ? "currently:" : "updated!"}`;
        return { socials: [post(final, url, diffUuid ? `Changes: https://deltastalkers.fyi/diff/?id=${diffUuid}` : null), { path: image, text: `Screenshot of the ${name} page` }], discord: message({ title: final, description: diffUuid ? `[View changes (diff)](https://deltastalkers.fyi/diff/?id=${diffUuid})` : null, url, image, color: 0x00ffff }) };
    },
    twitterProfile: ({ name, firstProfileCheck, url, image }) => {
        const final = `${name}'s ${firstProfileCheck ? "current Twitter profile:" : "Twitter profile updated!"}`;
        return { socials: [post(final, url), { path: image, text: `Screenshot of ${name}'s Twitter profile` }], discord: message({ title: final, url, image, color: 0x8000ff }) };
    },
    twitterPost: ({ firstTweetCheck, name, url, image, text, isRetweet }) => {
        const prefix = isRetweet ? "re" : "";
        const final = lastOrNew(firstTweetCheck, `${prefix}tweet by ${name}`);
        return { socials: [post(final, url), { path: image, text: (text && !isRetweet) ? `${name} on Twitter: "${text}"` : `Screenshot of ${name}'s ${prefix}tweet` }], discord: message({ title: final, url, image, color: 0x0000ff }) };
    },
    bskyProfile: ({ name, url, image }) => {
        const final = `${name}'s Bluesky profile updated!`;
        return { socials: [post(final, url), { path: image, text: `Screenshot of ${name}'s Bluesky profile` }], discord: message({ title: final, url, image, color: 0x8000ff }) };
    },
    bskyPost: ({ name, url, image, text, isRepost }) => {
        const prefix = isRepost ? "re" : "";
        const final = `New Bluesky ${prefix}post by ${name}!`;
        return { socials: [post(final, url), { path: image, text: text ? `${name} on Bluesky: "${text}"` : `Screenshot of ${name}'s Bluesky ${prefix}post` }], discord: message({ title: final, url, image, color: 0x0000ff }) };
    },
    discordLog: (content, obj) => {
        const buffer = Buffer.from(JSON.stringify(obj, null, 2), 'utf-8');
        const attachment = new AttachmentBuilder(buffer, { name: "content.json" });
        return { content, files: [attachment] };
    }
};