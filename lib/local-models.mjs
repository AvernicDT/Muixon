import fs from 'node:fs/promises';
import { createReadStream, createWriteStream, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { createHash, randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const runtime = {
  url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13638/llama-b13638-bin-win-vulkan-x64.zip',
  sha256: '3fcf65cb3fcf67e4d8f5aef195891af0b5f789bd2da34deddda16f36cd773b05', bytes: 31158109,
};
const definitions = [
  { id:'qwen3-4b', name:'Qwen3 4B · Local', file:'Qwen3-4B-Q4_K_M.gguf', repo:'Qwen/Qwen3-4B-GGUF', revision:'bc640142c66e1fdd12af0bd68f40445458f3869b', sha256:'7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5', bytes:2497280256, tools:true },
  { id:'qwen2.5-coder-1.5b', name:'Qwen2.5 Coder 1.5B · Local', file:'qwen2.5-coder-1.5b-instruct-q4_k_m.gguf', repo:'Qwen/Qwen2.5-Coder-1.5B-Instruct-GGUF', revision:'f86cb2c1fa58255f8052cc32aeede1b7482d4361', sha256:'cc324af070c2ecbfd324a30884d2f951a7ff756aba85cb811a6ec436933bb046', bytes:1117320768, tools:false },
];

async function checksum(filename) {
  const hash=createHash('sha256');for await(const chunk of createReadStream(filename))hash.update(chunk);return hash.digest('hex');
}

async function download(asset,target,send,signal) {
  if(existsSync(target) && (await fs.stat(target)).size===asset.bytes && await checksum(target)===asset.sha256)return;
  const temporary=`${target}.part`;
  const response=await fetch(asset.url,{signal,redirect:'follow'});
  if(!response.ok||!response.body)throw new Error(`Download returned HTTP ${response.status}.`);
  let transferred=0,last=0;const hash=createHash('sha256');
  const tracked=async function*(){for await(const bytes of Readable.fromWeb(response.body)){transferred+=bytes.length;hash.update(bytes);if(Date.now()-last>700){last=Date.now();send('progress',{file:path.basename(target),received:transferred,total:asset.bytes});}yield bytes;}};
  try {
    await pipeline(tracked(),createWriteStream(temporary),{signal});
    if(transferred!==asset.bytes||hash.digest('hex')!==asset.sha256)throw new Error('Downloaded file failed its published SHA-256 verification.');
    await fs.rename(temporary,target);send('progress',{file:path.basename(target),received:transferred,total:asset.bytes});
  } catch(error){await fs.rm(temporary,{force:true});throw error;}
}

function availablePort() {
  return new Promise((resolve,reject)=>{const server=net.createServer();server.once('error',reject);server.listen(0,'127.0.0.1',()=>{const {port}=server.address();server.close(()=>resolve(port));});});
}

function runCommand(file,args,options) {
  return new Promise((resolve,reject)=>{const process=spawn(file,args,{...options,windowsHide:true,shell:false,stdio:'ignore'});process.once('error',reject);process.once('close',code=>code===0?resolve():reject(new Error(`${file} exited with code ${code}.`)));});
}

export function createLocalModels(directory) {
  const root=path.join(directory,'local-models'), runtimeDir=path.join(root,'runtime'), modelsDir=path.join(root,'weights');
  const executable=path.join(runtimeDir,'llama-server.exe');
  const supported=process.platform==='win32'&&process.arch==='x64';
  let installing=false, child=null, loaded=null, queue=Promise.resolve(), idle;
  const installed=definition=>supported&&existsSync(executable)&&existsSync(path.join(modelsDir,definition.file));
  const partial=definition=>{try{const stats=statSync(path.join(modelsDir,`${definition.file}.part`));return Date.now()-stats.mtimeMs<90_000?Math.floor(stats.size/definition.bytes*100):null;}catch{return null;}};
  const catalog=()=>supported?definitions.map(definition=>({id:`local:${definition.id}`,provider:'local',model:definition.id,name:definition.name,vision:false,tools:definition.tools,installed:installed(definition),downloadBytes:definition.bytes,installProgress:partial(definition)})):[];

  async function install(id,send,signal) {
    if(!supported)throw new Error('Portable local models currently support Windows x64.');
    const definition=definitions.find(item=>item.id===id);if(!definition)throw new Error('Unknown local model.');
    if(installing||definitions.some(item=>partial(item)!==null))throw new Error('Another local model is being downloaded. Wait for it to finish.');
    installing=true;
    try {
      await fs.mkdir(runtimeDir,{recursive:true});await fs.mkdir(modelsDir,{recursive:true});
      if(!existsSync(executable)) {
        const zip=path.join(root,'llama-runtime.zip');send('activity','Downloading the official llama.cpp runtime…');await download(runtime,zip,send,signal);
        // Windows includes bsdtar, which can unpack the official ZIP without a shell.
        await runCommand('tar.exe',['-xf',zip,'-C',runtimeDir],{signal});
        if(!existsSync(executable))throw new Error('The portable runtime did not contain llama-server.exe.');
        await fs.rm(zip,{force:true});
      }
      const target=path.join(modelsDir,definition.file);
      send('activity',`Downloading ${definition.name} and verifying its checksum…`);
      await download({...definition,url:`https://huggingface.co/${definition.repo}/resolve/${definition.revision}/${encodeURIComponent(definition.file)}?download=true`},target,send,signal);
      return catalog();
    } finally { installing=false; }
  }

  function stop() {clearTimeout(idle);if(child){child.kill();child=null;}loaded=null;}
  async function start(definition,send,signal,acceleration=true) {
    if(loaded?.id===definition.id&&child?.exitCode===null)return loaded;
    stop();if(!installed(definition))throw new Error('Install the local model from Providers first.');
    const port=await availablePort(),key=randomBytes(24).toString('hex');
    const endpoint=`http://127.0.0.1:${port}`, filename=path.join(modelsDir,definition.file);
    send('activity',`Loading ${definition.name}${acceleration?' on your GPU':' on your CPU'}…`);
    const proc=spawn(executable,['-m',filename,'--alias',definition.id,'--host','127.0.0.1','--port',String(port),'--api-key',key,'-c','8192','--parallel','1','-ngl',acceleration?'99':'0','--jinja'],{cwd:runtimeDir,shell:false,windowsHide:true,stdio:['ignore','ignore','pipe']});
    child=proc;let failure='',spawnError;
    proc.stderr.on('data',chunk=>{failure=(failure+chunk.toString()).slice(-2500);});proc.on('error',error=>spawnError=error);
    proc.once('exit',()=>{if(child===proc){child=null;loaded=null;}});
    const startTime=Date.now();
    try {
      while(Date.now()-startTime<90000){
        if(signal.aborted)throw signal.reason;
        if(spawnError||proc.exitCode!==null)throw new Error(spawnError?.message||failure||'Local inference runtime exited.');
        try{const health=await fetch(`${endpoint}/health`,{headers:{Authorization:`Bearer ${key}`},signal:AbortSignal.any([signal,AbortSignal.timeout(1500)])});if(health.ok){loaded={id:definition.id,endpoint:`${endpoint}/v1/chat/completions`,key};return loaded;}}catch{}
        await new Promise(resolve=>setTimeout(resolve,500));
      }
      throw new Error('Local model loading timed out.');
    } catch(error){stop();if(acceleration&&!signal.aborted){send('activity','GPU loading failed. Trying CPU inference…');return start(definition,send,signal,false);}throw error;}
  }

  function run(id,send,signal,action) {
    const task=queue.then(async()=>{
      if(signal.aborted)throw signal.reason;
      const definition=definitions.find(item=>item.id===id);if(!definition)throw new Error('Unknown local model.');
      clearTimeout(idle);
      try {const connection=await start(definition,send,signal);return await action(connection);}
      finally {idle=setTimeout(stop,180000);idle.unref();}
    });
    queue=task.catch(()=>{});return task;
  }
  process.once('exit',stop);
  return {catalog,install,run,stop};
}
