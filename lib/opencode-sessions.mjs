import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const historyHash = messages => digest(messages.map(message => [message.role, message.content,
  (message.attachments || []).map(file => [file.name, file.type, file.data])]));

export function createOpenCodeSessions(directory) {
  const records = path.join(directory, 'native-sessions');
  const active = new Set();

  async function run(scope, model, request, root, action) {
    // Native session identifiers are issued and stored by the host, never accepted from API clients.
    const { nativeSessionId: ignored, ...safeRequest } = request;
    request = safeRequest;
    if (typeof request.sessionId !== 'string' || !/^[a-f0-9-]{36}$/i.test(request.sessionId) || request.messages.at(-1)?.role !== 'user') return action(request);
    const key = digest([scope, request.sessionId]);
    const config = digest([model.id, root, Boolean(request.commands), request.extensions || []]);
    if (active.has(key)) throw new Error('This conversation already has an active OpenCode run.');
    active.add(key);
    const filename = path.join(records, `${key}.json`);
    try {
      await fs.mkdir(records, { recursive: true });
      const previous = await fs.readFile(filename, 'utf8').then(JSON.parse).catch(error => {
        if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
        throw error;
      });
      const resume = previous?.config === config && /^ses_[a-zA-Z0-9_-]+$/.test(previous.id||'') && previous.history === historyHash(request.messages.slice(0, -1));
      // A failed or interrupted run may have modified the native conversation. Invalidate before sending.
      await fs.rm(filename, { force: true });
      const next = resume ? { ...request, nativeSessionId: previous.id, messages: request.messages.slice(-1) } : request;
      const result = await action(next);
      if (result?.sessionId && result.text) {
        const record = { id: result.sessionId, config, history: historyHash([...request.messages, { role: 'assistant', content: result.text }]) };
        const temporary = `${filename}.${randomUUID()}.tmp`;
        await fs.writeFile(temporary, JSON.stringify(record));
        try { await fs.rename(temporary, filename); }
        finally { await fs.rm(temporary, { force: true }); }
      }
      return result;
    } finally { active.delete(key); }
  }

  return { run };
}
