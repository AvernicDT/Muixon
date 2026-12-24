import fs from 'node:fs/promises';
import path from 'node:path';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export async function credentialStore(directory) {
  const keyPath = path.join(directory, 'credentials.key');
  const dataPath = path.join(directory, 'credentials.enc');
  await fs.mkdir(directory, { recursive: true });
  let key;
  try { key = await fs.readFile(keyPath); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    key = randomBytes(32);
    try { await fs.writeFile(keyPath, key, { flag: 'wx', mode: 0o600 }); }
    catch (writeError) { if (writeError.code !== 'EEXIST') throw writeError; key = await fs.readFile(keyPath); }
  }
  let data = {};
  try {
    const bytes = await fs.readFile(dataPath);
    const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(12, 28));
    data = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8'));
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  let queue = Promise.resolve();
  return {
    data,
    save(name, value) {
      const update = queue.then(async () => {
        const next = { ...data, [name]: value };
        const nonce = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, nonce);
        const encoded = Buffer.concat([cipher.update(JSON.stringify(next), 'utf8'), cipher.final()]);
        const file = `${dataPath}.${crypto.randomUUID()}.tmp`;
        await fs.writeFile(file, Buffer.concat([nonce, cipher.getAuthTag(), encoded]), { mode: 0o600 });
        await fs.rename(file, dataPath); data = next;
      });
      queue = update.catch(() => {}); return update;
    },
  };
}
