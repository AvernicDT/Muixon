import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { importFreebuffMessages } from '../public/freebuff-import.js';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const chatId = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
const maxTranscript = 12 * 1024 * 1024;

function configDirectory() {
  const configured = process.env.FREEBUFF_CONFIG_DIR;
  return configured && path.isAbsolute(configured) ? configured : path.join(os.homedir(), '.config', 'manicode');
}

function isolatedChat(folder, root) {
  const pieces=path.relative(path.join(root,'freebuff'),folder).split(path.sep);
  return pieces.length===2 && (pieces[0]==='guest'||uuid.test(pieces[0])) && uuid.test(pieces[1]);
}

async function directories(directory) {
  try { return (await fs.readdir(directory,{withFileTypes:true})).filter(entry=>entry.isDirectory()&&chatId.test(entry.name)).map(entry=>entry.name); }
  catch(error) { if(error.code==='ENOENT')return [];throw error; }
}

async function transcriptStat(directory,id) {
  const filename=path.join(directory,id,'chat-messages.json');
  try {
    const stat=await fs.lstat(filename);
    if(!stat.isFile()||stat.isSymbolicLink())return null;
    const root=await fs.realpath(directory),actual=await fs.realpath(filename);
    const relative=path.relative(root,actual);
    if(relative!==path.join(id,'chat-messages.json'))return null;
    return {id,filename,mtime:stat.mtimeMs,size:stat.size};
  }catch(error){if(error.code==='ENOENT')return null;throw error;}
}

// Freebuff stores its native chat-messages.json in a project folder named after
// the working directory's basename. Muixon chat folders have unique UUIDs.
// For shared coding projects, only follow an explicit chat ID or a new chat
// whose first user prompt matches the task sent from this Muixon session.
export async function createFreebuffTranscript({folder,chatRoot,resume,promptPrefix='',configDir=configDirectory()}) {
  const privateChat=isolatedChat(folder,await fs.realpath(chatRoot));
  let bound=typeof resume==='string'&&chatId.test(resume)?resume:null;
  if(!privateChat&&!bound&&(resume===true||!promptPrefix))return null;
  const directory=path.join(configDir,'projects',path.basename(folder),'chats');
  const existing=new Set(await directories(directory));
  const started=Date.now();
  let lastStamp='',lastWarning='';

  async function read() {
    const names=privateChat&&bound?await directories(directory):bound?[bound]:(await directories(directory)).filter(id=>resume===true&&privateChat||!existing.has(id));
    const candidates=(await Promise.all(names.map(id=>transcriptStat(directory,id)))).filter(candidate=>candidate&&(!bound||candidate.id===bound||privateChat&&candidate.mtime>=started)).sort((a,b)=>b.mtime-a.mtime);
    for(const candidate of candidates){
      const stamp=`${candidate.id}:${candidate.mtime}:${candidate.size}`;
      if(stamp===lastStamp)return null;
      if(candidate.size>maxTranscript){if(lastWarning!==stamp){lastWarning=stamp;return {warning:'Native conversation is too large for automatic sync. Use Freebuff’s Export chat option.'};}return null;}
      let raw;
      try{raw=JSON.parse(await fs.readFile(candidate.filename,'utf8'));}catch(error){if(error.code==='ENOENT'||error instanceof SyntaxError)continue;throw error;}
      if(!Array.isArray(raw)||!raw.length)continue;
      const first=raw.find(message=>message?.variant==='user'&&typeof message.content==='string');
      if(!first)continue;
      if(!privateChat&&!bound&&!first.content.trim().startsWith(promptPrefix.trim()))continue;
      const messages=importFreebuffMessages(raw);
      if(Buffer.byteLength(JSON.stringify(messages))>3*1024*1024){if(lastWarning!==stamp){lastWarning=stamp;return {warning:'Native conversation exceeds the automatic sync size. Use Save to Muixon or export it.'};}return null;}
      bound=candidate.id;lastStamp=stamp;
      const lastUserIndex=messages.findLastIndex(message=>message.role==='user');
      const following=messages.slice(lastUserIndex+1);
      const reply=following.filter(message=>message.role==='assistant'&&message.content&&!message.error).at(-1);
      const error=following.findLast(message=>message.error)?.error;
      return {chatId:bound,messages,reply:reply?.content||'',error:error||'',complete:Boolean(reply&&reply.nativeComplete),modified:candidate.mtime};
    }
    return null;
  }

  return {read};
}
