import fs from 'node:fs/promises';
import path from 'node:path';

export const imageModels = [
  { id: 'klein', name: 'FLUX.2 Klein 4B', provider: 'huggingface', space: 'black-forest-labs-flux-2-klein-4b', model: '@cf/black-forest-labs/flux-2-klein-4b', description: 'Fast image generation' },
  { id: 'schnell', name: 'FLUX.1 Schnell', provider: 'huggingface', space: 'black-forest-labs-flux-1-schnell', model: '@cf/black-forest-labs/flux-1-schnell', description: 'Fast, general-purpose generation' },
  { id: 'dev', name: 'FLUX.1 Dev', provider: 'huggingface', space: 'black-forest-labs-flux-1-dev', description: 'Detailed generation' },
  { id: 'flux2dev', name: 'FLUX.2 Dev', provider: 'cloudflare', model: '@cf/black-forest-labs/flux-2-dev', description: 'Detailed generation' },
];

let cloudflare = { account: process.env.CLOUDFLARE_ACCOUNT_ID || '', key: process.env.CLOUDFLARE_API_TOKEN || '' };
let comfy = { url: process.env.COMFYUI_URL || 'http://127.0.0.1:8188', workflow: null };
let huggingface = process.env.HF_TOKEN || process.env.HUGGINGFACE_HUB_TOKEN || '';

export function imageStatus() {
  return { huggingface: true, huggingfaceKey: Boolean(huggingface), cloudflare: Boolean(cloudflare.account && cloudflare.key), comfyui: Boolean(comfy.workflow), comfyuiUrl: comfy.url };
}

export function configureImages(provider, data) {
  if (provider === 'cloudflare') {
    if (!/^[a-f0-9]{32}$/i.test(data.account || '') || !String(data.key || '').trim()) throw new Error('Enter your Cloudflare account ID and API token.');
    cloudflare = { account: data.account, key: String(data.key).trim() };
  } else if (provider === 'huggingface') {
    huggingface=String(data.key || '').trim();
  } else if (provider === 'comfyui') {
    const endpoint = new URL(data.url);
    if (endpoint.protocol !== 'http:' && endpoint.protocol !== 'https:') throw new Error('Enter an HTTP(S) ComfyUI endpoint.');
    if (!['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname)) throw new Error('Connect a ComfyUI instance running on this computer.');
    const workflow = typeof data.workflow === 'string' ? JSON.parse(data.workflow) : data.workflow;
    if (!workflow || typeof workflow !== 'object' || !JSON.stringify(workflow).includes('{{prompt}}')) throw new Error('Export an API-format FLUX.1 Dev workflow with {{prompt}} in its positive prompt node.');
    comfy = { url: endpoint.origin, workflow };
  } else throw new Error('Unknown image provider.');
  return imageStatus();
}

function decodeImage(value) {
  if (typeof value !== 'string' || !value.length) throw new Error('The image provider returned no image.');
  const bytes = Buffer.from(value.replace(/^data:image\/[^;,]+;base64,/, ''), 'base64');
  if (bytes.length > 20 * 1024 * 1024) throw new Error('Image exceeds the local size limit.');
  return bytes;
}

function imageType(bytes) {
  if (bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'png';
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'jpg';
  if (bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP') return 'webp';
  throw new Error('Image provider returned an unsupported or invalid image.');
}

async function runCloudflare(model, prompt, signal) {
  if (!imageStatus().cloudflare) throw new Error('Connect a free-plan Cloudflare Workers AI account in Providers.');
  const url = `https://api.cloudflare.com/client/v4/accounts/${cloudflare.account}/ai/run/${model.model}`;
  const headers = { Authorization: `Bearer ${cloudflare.key}` };
  let body;
  if (model.id === 'schnell') {
    headers['Content-Type'] = 'application/json'; body = JSON.stringify({ prompt, steps: 4 });
  } else {
    body = new FormData(); body.append('prompt', prompt); body.append('width', '1024'); body.append('height', '1024');
    if (model.id === 'flux2dev') body.append('steps', '15');
  }
  const response = await fetch(url, { method: 'POST', headers, body, signal });
  if (!response.ok) throw new Error(`Workers AI returned HTTP ${response.status}: ${(await response.text()).slice(0, 1000)}`);
  if (response.headers.get('content-type')?.startsWith('image/')) return Buffer.from(await response.arrayBuffer());
  const result = await response.json();
  if (result.success === false) throw new Error(result.errors?.[0]?.message || 'Image generation failed.');
  return decodeImage(result.result?.image || result.image);
}

async function runSpace(model, prompt, signal) {
  const origin=`https://${model.space}.hf.space`;
  const headers={'Content-Type':'application/json'};
  if(huggingface)headers.Authorization=`Bearer ${huggingface}`;
  const parameters = model.id==='klein' ? [prompt,[], 'Distilled (4 steps)',0,true,1024,1024,4,1,false]
    : model.id==='dev' ? [prompt,0,true,1024,1024,3.5,28] : [prompt,0,true,1024,1024,4];
  const endpoint=`${origin}/gradio_api/call/infer`;
  const response=await fetch(endpoint,{method:'POST',headers,body:JSON.stringify({data:parameters}),signal});
  if(!response.ok)throw new Error(`Free FLUX demo returned HTTP ${response.status}: ${(await response.text()).slice(0,700)}`);
  const {event_id}=await response.json();
  if(typeof event_id!=='string'||!/^[a-zA-Z0-9_-]+$/.test(event_id))throw new Error('FLUX demo returned no job ID.');
  const result=await fetch(`${endpoint}/${event_id}`,{headers,signal});
  if(!result.ok)throw new Error(`FLUX demo queue returned HTTP ${result.status}.`);
  let buffer='', event='', output;
  const decoder=new TextDecoder();
  for await(const chunk of result.body){
    buffer+=decoder.decode(chunk,{stream:true});let newline;
    while((newline=buffer.indexOf('\n'))!==-1){
      const line=buffer.slice(0,newline).trim();buffer=buffer.slice(newline+1);
      if(line.startsWith('event:'))event=line.slice(6).trim();
      if(line.startsWith('data:')){
        const data=line.slice(5).trim();
        if(event==='error')throw new Error(`FLUX demo could not generate the image. ${data==='null'?'Check the free GPU quota or try a connected image provider.':data.slice(0,700)}`);
        if(event==='complete')output=JSON.parse(data);
      }
    }
    if(output)break;
  }
  const image=output?.[0];
  if(!image?.url)throw new Error('The FLUX demo returned no image. Its free quota may be exhausted.');
  if(image.url.startsWith('data:image/'))return decodeImage(image.url);
  const imageUrl=new URL(image.url,origin);
  if(imageUrl.origin!==origin)throw new Error('The FLUX demo returned an unexpected image host.');
  const file=await fetch(imageUrl,{headers,signal,redirect:'error'});
  if(!file.ok)throw new Error('Could not download the generated FLUX image.');
  return Buffer.from(await file.arrayBuffer());
}

function replacePrompt(value, prompt) {
  if (typeof value === 'string') return value.replaceAll('{{prompt}}', prompt);
  if (Array.isArray(value)) return value.map(item => replacePrompt(item, prompt));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, replacePrompt(item, prompt)]));
  return value;
}

async function runComfy(prompt, signal) {
  if (!comfy.workflow) throw new Error('Configure a local FLUX.1 Dev ComfyUI workflow in Providers.');
  const response = await fetch(`${comfy.url}/prompt`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: replacePrompt(comfy.workflow, prompt), client_id: crypto.randomUUID() }), signal });
  if (!response.ok) throw new Error(`ComfyUI rejected the workflow: ${(await response.text()).slice(0, 1000)}`);
  const { prompt_id } = await response.json();
  if (!prompt_id) throw new Error('ComfyUI returned no job ID.');
  while (!signal.aborted) {
    await new Promise((resolve, reject) => {
      const finish = () => { signal.removeEventListener('abort', cancel); resolve(); };
      const timer = setTimeout(finish, 1200);
      function cancel() { clearTimeout(timer); signal.removeEventListener('abort', cancel); reject(signal.reason); }
      if (signal.aborted) cancel(); else signal.addEventListener('abort', cancel, { once: true });
    });
    const history = await fetch(`${comfy.url}/history/${encodeURIComponent(prompt_id)}`, { signal });
    if (!history.ok) throw new Error(`ComfyUI history returned HTTP ${history.status}`);
    const job = (await history.json())[prompt_id];
    if (job?.status?.status_str === 'error') throw new Error('The ComfyUI workflow failed. Check its console.');
    const image = Object.values(job?.outputs || {}).flatMap(output => output.images || [])[0];
    if (!image) continue;
    const query = new URLSearchParams({ filename: image.filename, subfolder: image.subfolder || '', type: image.type || 'output' });
    const result = await fetch(`${comfy.url}/view?${query}`, { signal });
    if (!result.ok) throw new Error('Could not retrieve the generated image.');
    return Buffer.from(await result.arrayBuffer());
  }
  throw signal.reason;
}

export async function generateImage({ model: id, prompt }, directory, signal) {
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 2048) throw new Error('Enter an image description, up to 2,048 characters.');
  const model = imageModels.find(item => item.id === id);
  if (!model) throw new Error('Choose a supported image model.');
  const limitedSignal = AbortSignal.any([signal, AbortSignal.timeout(600000)]);
  let bytes;
  if(model.id==='dev'&&comfy.workflow)bytes=await runComfy(prompt,limitedSignal);
  else if(model.model&&imageStatus().cloudflare)bytes=await runCloudflare(model,prompt,limitedSignal);
  else if(model.space)bytes=await runSpace(model,prompt,limitedSignal);
  else throw new Error('Connect Cloudflare Workers AI to use FLUX.2 Dev.');
  const extension = imageType(bytes);
  if (bytes.length > 20 * 1024 * 1024) throw new Error('Generated image is too large.');
  await fs.mkdir(directory, { recursive: true });
  const filename = `${crypto.randomUUID()}.${extension}`;
  await fs.writeFile(path.join(directory, filename), bytes, { flag: 'wx' });
  return { url: `/api/image-files/${filename}`, filename, model: model.name, prompt };
}
