import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const cookieName = 'muixon_session';
const digest = value => createHash('sha256').update(value).digest('hex');

async function readJson(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}

async function writeJson(file, value) {
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  await fs.writeFile(temporary, JSON.stringify(value), { mode: 0o600 });
  await fs.rename(temporary, file);
}

export async function createAccounts(directory) {
  await fs.mkdir(directory, { recursive: true });
  const accountFile = path.join(directory, 'account.json');
  const stateFile = path.join(directory, 'account-state.json');
  const sessionsFile = path.join(directory, 'account-sessions.json');
  let account = await readJson(accountFile, null);
  let storage = await readJson(stateFile, { revision: 0, state: null });
  const sessions = new Map(account ? Object.entries(await readJson(sessionsFile, {})) : []);
  let queue = Promise.resolve();
  let failedLogins = [];
  const transaction = task => {
    const result = queue.then(task);
    queue = result.catch(() => {});
    return result;
  };

  function authenticate(req) {
    const token = (req.headers.cookie || '').split(';').map(value => value.trim()).find(value => value.startsWith(`${cookieName}=`))?.split('=')[1];
    if (!token || !account) return null;
    const session = sessions.get(digest(token));
    if (!session || session.expires <= Date.now()) return null;
    return { id: account.id, name: account.name };
  }

  function setCookie(req, res, token = '') {
    const secure = req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https';
    res.setHeader('Set-Cookie', `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${token ? 2592000 : 0}${secure ? '; Secure' : ''}`);
  }

  async function issueSession(req, res) {
    const token = randomBytes(32).toString('hex');
    for (const [id, session] of sessions) if (session.expires <= Date.now()) sessions.delete(id);
    sessions.set(digest(token), { expires: Date.now() + 30 * 86400000 });
    await writeJson(sessionsFile, Object.fromEntries(sessions));
    setCookie(req, res, token);
    return { id: account.id, name: account.name };
  }

  function checkPassword(password) {
    if (typeof password !== 'string' || password.length > 256 || !account) return false;
    const computed = scryptSync(password, account.salt, 64);
    return timingSafeEqual(computed, Buffer.from(account.hash, 'hex'));
  }

  return {
    authenticate,
    info(req) { return { account: authenticate(req), hasAccount: Boolean(account) }; },
    async register(req, res, data, local) {
      return transaction(async () => {
        if (!local || account) throw new Error('Create the Muixon owner account on the host computer first.');
        const name = String(data.name || '').trim();
        if (!name || name.length > 80 || typeof data.password !== 'string' || data.password.length < 8 || data.password.length > 256) throw new Error('Enter a name and a password of 8–256 characters.');
        const salt = randomBytes(32).toString('hex');
        const record = { id: crypto.randomUUID(), name, salt, hash: scryptSync(data.password, salt, 64).toString('hex') };
        await writeJson(accountFile, record); account = record;
        const guest=path.join(directory,'images','guest'), owner=path.join(directory,'images',record.id);
        try {
          const files=await fs.readdir(guest);await fs.mkdir(owner,{recursive:true});
          for(const filename of files)if(/^[\da-f-]{36}\.(png|jpg|webp)$/.test(filename))await fs.rename(path.join(guest,filename),path.join(owner,filename));
        } catch(error) { if(error.code!=='ENOENT') console.warn('Some guest image files could not be moved into the owner account.'); }
        return { account: await issueSession(req, res), ...storage };
      });
    },
    login(req, res, data) {
      return transaction(async()=>{
        failedLogins = failedLogins.filter(time => time > Date.now() - 60000);
        if (failedLogins.length >= 8) throw new Error('Too many sign-in attempts. Try again in a minute.');
        if (!checkPassword(data.password)) { failedLogins.push(Date.now()); throw new Error('Incorrect password.'); }
        failedLogins = [];
        return { account: await issueSession(req, res), ...storage };
      });
    },
    logout(req, res) {
      return transaction(async()=>{
        const token = (req.headers.cookie || '').split(';').map(value => value.trim()).find(value => value.startsWith(`${cookieName}=`))?.split('=')[1];
        if (token) sessions.delete(digest(token)); await writeJson(sessionsFile,Object.fromEntries(sessions));setCookie(req, res);
      });
    },
    snapshot(req) {
      if (!authenticate(req)) throw new Error('Sign in to sync your chats.');
      return storage;
    },
    async update(req, data) {
      if (!authenticate(req)) throw new Error('Sign in to sync your chats.');
      return transaction(async () => {
        if (!authenticate(req)) throw new Error('Your account session has ended.');
        if (data.revision !== storage.revision) return { conflict: true, ...storage };
        if (!data.state || !Array.isArray(data.state.sessions) || !Array.isArray(data.state.extensions)) throw new Error('Invalid synchronized data.');
        const next = { revision: storage.revision + 1, state: data.state };
        await writeJson(stateFile, next); storage = next; return { revision: storage.revision };
      });
    },
    async remove(req, res, password) {
      return transaction(async () => {
        if (!authenticate(req) || !checkPassword(password)) throw new Error('Enter the owner password to delete the account.');
        const images=path.join(directory,'images',account.id);
        try{for(const filename of await fs.readdir(images))if(/^[\da-f-]{36}\.(png|jpg|webp)$/.test(filename))await fs.rm(path.join(images,filename),{force:true});await fs.rmdir(images).catch(()=>{});}catch(error){if(error.code!=='ENOENT')throw error;}
        await fs.rm(accountFile, { force: true }); await fs.rm(stateFile, { force: true });await fs.rm(sessionsFile,{force:true});
        account = null; storage = { revision: 0, state: null }; sessions.clear(); setCookie(req, res);
      });
    },
  };
}
