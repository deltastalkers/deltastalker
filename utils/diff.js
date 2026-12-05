import { randomUUID } from "node:crypto";
import { writeFileSync } from 'node:fs';
import { mkdirSync } from "node:fs";
import { createPatch } from 'diff';

export default function generateDiffFile(oldContent, newContent, file, options, uuid=randomUUID()) {
    const patch = createPatch(file || ' ', oldContent, newContent, null, null, { context: 5 });
    const path = `./diff/${uuid}.json`;
    mkdirSync("./diff/", { recursive: true });
    writeFileSync(path, JSON.stringify({ ...options, patch }));
    return uuid;
};