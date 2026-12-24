import { compileProject, defaultEntry } from './compiler.js';

const $=id=>document.getElementById(id);
const request=(action,data={})=>{
  const response=JSON.parse(globalThis.MuixonProjects.call(action,JSON.stringify(data)));
  if(response.error)throw new Error(response.error);
  return response.value;
};
let project='',file='',saved='',busy=false,compiler;
const dirty=()=>$('source').value!==saved;
const discard=()=>!dirty()||confirm('Discard the unsaved changes to this file?');
function status(message,error=false){$('status').textContent=message;$('status').classList.toggle('error',error);}
function refreshProjects(){
  const list=request('projects');$('projects').replaceChildren(new Option('Choose a project',''),...list.map(name=>new Option(name,name)));$('projects').value=project;
}
function refreshFiles(){
  const names=project?request('files',{project}):[];
  $('files').replaceChildren(...names.map(name=>{const button=document.createElement('button');button.textContent=name;button.setAttribute('aria-current',String(name===file));button.onclick=()=>{if(discard())openFile(name);};return button;}));
  return names;
}
function openFile(name){
  file=name;saved='';$('source').value='';$('filename').textContent=name||'Choose a file';$('source').disabled=$('save').disabled=true;
  if(name){try{saved=request('read',{project,path:name});$('source').value=saved;$('source').disabled=false;status('');}catch(error){status(error.message,true);}}
  refreshFiles();
}
function selectProject(name){
  project=name;try{localStorage.setItem('project',name);}catch{}
  $('empty').hidden=Boolean(name);$('workbench').hidden=$('build-panel').hidden=!name;$('export-project').disabled=!name;
  refreshProjects();
  const names=refreshFiles(), inputs=Object.fromEntries(names.map(name=>[name,true]));
  $('entry').value=name?(localStorage.getItem(`entry:${name}`)||defaultEntry(inputs)):'';
  openFile(names.find(name=>name===$('entry').value)||names[0]||'');
}
function saveFile(){
  if(!file||!dirty())return;
  request('save',{project,path:file,text:$('source').value,create:false});saved=$('source').value;$('save').disabled=true;status('Saved on this device.');
}
async function buildProject(preview){
  if(busy||!project)return;
  busy=true;const buttons=['build','run','projects','import-project','export-project','new-project','new-file','entry'];
  buttons.forEach(id=>{$(id).disabled=true;});
  try{
    saveFile();status('Building on this device…');
    compiler ||= globalThis.esbuild.initialize({wasmURL:new URL('/esbuild.wasm',location.href).href,worker:true}).catch(error=>{compiler=null;throw error;});
    await compiler;
    const inputs=request('inputs',{project}),entry=$('entry').value.trim();
    const output=await compileProject(globalThis.esbuild,inputs,entry);
    request('build',{project,output});try{localStorage.setItem(`entry:${project}`,entry);}catch{}
    status('Build complete.');if(preview)request('preview',{project});
  }catch(error){status(error.message,true);}
  finally{busy=false;buttons.forEach(id=>{$(id).disabled=false;});}
}

globalThis.requestWorkspaceExit=()=>{if(discard())request('back');};
$('back').onclick=globalThis.requestWorkspaceExit;
$('projects').onchange=()=>{if(discard())selectProject($('projects').value);else $('projects').value=project;};
$('new-project').onclick=()=>{if(discard()){$('create-form').reset();$('create-error').textContent='';$('create-dialog').showModal();}};
$('create-form').onsubmit=event=>{event.preventDefault();try{const name=request('create',{name:$('name').value,template:$('template').value});$('create-dialog').close();selectProject(name);status('Project created on this device.');}catch(error){$('create-error').textContent=error.message;}};
$('new-file').onclick=()=>{if(discard()){$('file-form').reset();$('file-error').textContent='';$('file-dialog').showModal();}};
$('file-form').onsubmit=event=>{event.preventDefault();const name=$('relative').value.trim();try{request('save',{project,path:name,text:'',create:true});$('file-dialog').close();openFile(name);$('source').focus();}catch(error){$('file-error').textContent=error.message;}};
for(const button of document.querySelectorAll('[data-close]'))button.onclick=()=>button.closest('dialog').close();
$('source').oninput=()=>{$('save').disabled=!dirty();};
$('save').onclick=()=>{try{saveFile();}catch(error){status(error.message,true);}};
$('build').onclick=()=>buildProject(false);
$('run').onclick=()=>buildProject(true);
$('import-project').onclick=()=>{if(discard())request('import');};
$('export-project').onclick=()=>{try{saveFile();request('export',{project});}catch(error){status(error.message,true);}};
globalThis.archiveFinished=(name,message)=>{if(name)selectProject(name);status(message);};
try{const recent=localStorage.getItem('project')||'';selectProject(request('projects').includes(recent)?recent:'');}catch(error){status(error.message,true);}
