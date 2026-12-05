import { createHash, timingSafeEqual } from "node:crypto";
import axios from "axios";

export const sha256sum = data => createHash('sha256').update(data).digest('hex');

export const validateCredentials = (input, expected) => {
    const inputBuf = Buffer.from(sha256sum(input));
    const expectedBuf = Buffer.from(sha256sum(expected));
    return inputBuf.length === expectedBuf.length && timingSafeEqual(inputBuf, expectedBuf);
};

export const validateURL = str => {
    if (!str || typeof str !== 'string') return false;
    try {
        const url = new URL(str);
        return url.protocol === "http:" || url.protocol === "https:";
    } catch {
        return false;
    };
};

export const url256sum = async url => {
    if (!validateURL(url)) throw new Error(`Invalid URL: ${url}`);
    const response = await axios.get(url, { responseType: 'arraybuffer' });
    return sha256sum(response.data);
};