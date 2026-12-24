const extensions=['.ts','.tsx','.js','.jsx','.mjs','.json','.css'];

function resolvePath(request, importer) {
  const parts=request.startsWith('/')?[]:importer.split('/').slice(0,-1);
  for(const part of request.split('/')){
    if(!part||part==='.')continue;
    if(part==='..'){if(!parts.length)return null;parts.pop();}
    else parts.push(part);
  }
  return parts.join('/');
}

export function defaultEntry(files) {
  const candidates=['src/main.ts','src/main.js','src/index.ts','src/index.js','main.ts','main.js','index.ts','index.js'];
  return candidates.find(file=>Object.hasOwn(files,file))||Object.keys(files).find(file=>/\.(?:m?js|tsx?)$/i.test(file))||'';
}

export async function compileProject(esbuild, files, entry) {
  if(!Object.hasOwn(files,entry)||!/\.(?:m?js|jsx|tsx?)$/i.test(entry))throw new Error('Choose a JavaScript or TypeScript entry file in this project.');
  const resolve=filename=>[filename,...extensions.map(ext=>filename+ext),...extensions.map(ext=>`${filename}/index${ext}`)].find(candidate=>Object.hasOwn(files,candidate));
  const plugin={name:'local-project',setup(build){
    build.onResolve({filter:/.*/},args=>{
      if(args.kind==='entry-point')return {path:entry,namespace:'project'};
      if(args.kind==='url-token')return {path:args.path,external:true};
      if(!args.path.startsWith('.')&&!args.path.startsWith('/'))return {errors:[{text:`${args.path} is not bundled. Use a relative import from the project.`}]};
      const path=resolvePath(args.path,args.importer), found=path&&resolve(path);
      return found?{path:found,namespace:'project'}:{errors:[{text:`Could not resolve ${args.path} from ${args.importer}.`}]};
    });
    build.onLoad({filter:/.*/,namespace:'project'},args=>{
      const suffix=args.path.split('.').at(-1).toLowerCase();
      return {contents:files[args.path],loader:suffix==='mjs'?'js':suffix};
    });
  }};
  const result=await esbuild.build({entryPoints:{app:entry},outdir:'/dist',bundle:true,write:false,format:'iife',platform:'browser',target:'es2019',plugins:[plugin],logLevel:'silent'});
  const output=Object.fromEntries(result.outputFiles.map(file=>[file.path.split('/').at(-1),file.text]));
  let html=files['index.html']||'<!doctype html>\n<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Local project</title><body><main id="app"></main></body></html>';
  let hasScript=false;
  html=html.replace(/<script\b[^>]*\bsrc\s*=\s*(["'])([^"']+)\1[^>]*>\s*<\/script>/gi,(tag,quote,src)=>{
    const filename=src.replace(/^\.\/|^\//,'');
    if(filename!==entry&&filename!=='app.js'&&filename!=='dist/app.js')return tag;
    hasScript=true;return '<script src="./app.js" defer></script>';
  });
  const insert=(content,closing,fragment)=>closing.test(content)?content.replace(closing,tag=>`${fragment}\n${tag}`):`${content}\n${fragment}`;
  if(!hasScript)html=insert(html,/<\/body>/i,'<script src="./app.js" defer></script>');
  if(output['app.css']&&!/href\s*=\s*["'](?:\.\/)?app\.css["']/i.test(html))html=insert(html,/<\/head>/i,'<link rel="stylesheet" href="./app.css">');
  return {...output,'index.html':html};
}
