import StealthPlugin from 'puppeteer-extra-plugin-stealth';
import { execFile } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import puppeteer from 'puppeteer-extra';
import { promisify } from "node:util";
import { mkdirSync } from "node:fs";
puppeteer.use(StealthPlugin());

const execFileAsync = promisify(execFile);
const sleep = timeout => new Promise(resolve => setTimeout(resolve, timeout));
const moduleDir = dirname(fileURLToPath(import.meta.url));
const scriptPath = resolve(moduleDir, "watermarker.py");
const dogcheck = resolve(moduleDir, "dogcheck.png");
let queue = Promise.resolve();
async function takeScreenshot(url, { filename = `${randomUUID()}`, width = 1920, height = 1080, fullPage = false, timeout, element, cookies, evalme, progress = (data, error) => { } }) {
    mkdirSync("./screenshots/", { recursive: true });
    progress("launching...");
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-blink-features=AutomationControlled'] });
    let closed = false;
    try {
        if (cookies) {
            progress("setting cookies...");
            await browser.setCookie(...cookies);
        };
        progress("opening page...");
        const page = await browser.newPage();
        await page.setUserAgent({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36' });
        progress("setting viewport...");
        await page.setViewport({ width, height, deviceScaleFactor: 2 });
        if (evalme) {
            progress("running eval...");
            await evalme(page);
        };
        progress(`going to URL (${url})...`);
        await page.goto(url, { waitUntil: 'domcontentloaded' });
        if (timeout) {
            progress(`waiting for ${timeout / 1000}s...`);
            await sleep(timeout);
        };
        let target = page;
        if (element) {
            progress("waiting for element to load...");
            try {
                const el = await page.waitForSelector(element);
                if (!fullPage) target = el;
            } catch (e) {
                progress("error waiting for element, taking full page screenshot instead", e);
            };
        };
        progress("taking screenshot...");
        const path = `./screenshots/${filename}.png`;
        await target.screenshot({ path, fullPage });
        progress(`screenshot saved to ${path}`);
        progress("closing browser...");
        await browser.close();
        closed = true;
        try {
            const { stdout } = await execFileAsync("python", [scriptPath, resolve(path)], { cwd: moduleDir });
            const watermarkedPath = stdout.trim();
            progress(`watermarked screenshot saved to ${watermarkedPath}`);
            return watermarkedPath;
        } catch (e) {
            progress("error watermarking screenshot", e);
            return path;
        };
    } finally {
        if (!closed) {
            progress("closing browser...");
            try {
                await browser.close();
            } catch {
                browser.process()?.kill("SIGKILL");
            };
            closed = true;
        };
    };
};

export default function screenshot(url, options = {}) {
    const onerror = options.progress ?? (() => { });
    const task = queue.then(async () => {
        let attempt = 0;
        while (true) {
            try {
                return await takeScreenshot(url, options);
            } catch (e) {
                if (attempt < 3) {
                    attempt++;
                    onerror(`error taking screenshot, retrying (attempt ${attempt})...`, e);
                    await sleep(1000);
                } else {
                    onerror(`couldn't take screenshot after ${attempt} attempts, returning placeholder image`, e);
                    return dogcheck;
                };
            };
        };
    });
    queue = task.catch(() => { });
    return task;
};