import {build} from 'esbuild';
import {copyFile,mkdir} from 'node:fs/promises';
await mkdir('web/dist',{recursive:true});
await build({entryPoints:['web/main.jsx'],bundle:true,minify:true,jsx:'automatic',
  outdir:'web/dist',loader:{'.woff2':'file','.svg':'dataurl'},define:{'process.env.NODE_ENV':'"production"'}});
await copyFile('web/index.html','web/dist/index.html');
