import {createRequire} from 'node:module'
import {resolve,dirname} from 'node:path'
const require=createRequire(import.meta.url)
const store=require.resolve('vitest').split('/vitest@')[0]
const zod=dirname(require.resolve('zod',{paths:[store+'/zod@3.25.76']}))
const libs=['schema','core','content','analytics','ai-providers','renderer']
const alias=Object.fromEntries(libs.map(name=>['@traitverse/'+name,resolve('packages/'+name+'/src')]))
alias.zod=zod
for(const n of ['idb-keyval','react','react-dom','react-is','zustand','phaser','recharts']){
 const file=require.resolve(n,{paths:[store]})
 alias[n]=file.slice(0,file.lastIndexOf('/'+n+'/')+n.length+1)
}
alias.tailwindcss=require.resolve('tailwindcss/index.css',{paths:[store]})
if(process.argv[2]==='build'){
 const {build}=await import('vite')
 const react=(await import(require.resolve('@vitejs/plugin-react',{paths:[store]}))).default
 const tailwind=(await import(require.resolve('@tailwindcss/vite',{paths:[store]}))).default
 await build({root:resolve('apps/web'),configFile:false,envFile:false,resolve:{alias},base:process.argv[3]??'/',worker:{format:'es'},plugins:[react(),tailwind()]})
 process.exit(0)
}
if(process.argv[2]==='types'){
const ts=(await import('typescript')).default
const parsed=ts.parseJsonConfigFileContent({extends:'./tsconfig.base.json',compilerOptions:{skipLibCheck:true,paths:Object.fromEntries([...libs.map(n=>['@traitverse/'+n+'/*',[alias['@traitverse/'+n]+'/*']]),['zod',[zod]]])},include:['packages/core/src/**/*.ts','packages/schema/src/**/*.ts','packages/content/src/**/*.ts','tests/v3/environment/**/*.ts']},ts.sys,process.cwd())
const program=ts.createProgram(parsed.fileNames,parsed.options)
console.log(parsed.fileNames.length,program.getSourceFiles().length)
const issues=ts.getPreEmitDiagnostics(program)
console.log(ts.formatDiagnostics(issues,{getCurrentDirectory:process.cwd,getCanonicalFileName:x=>x,getNewLine:()=> '\n'}))
process.exitCode=issues.length?1:0
}else if(process.argv[2]==='lint'){
const {spawnSync}=await import('node:child_process')
const lint=spawnSync(process.execPath,[resolve(dirname(require.resolve('oxlint')),'../bin/oxlint'),'--react-plugin','-D','correctness','-D','typescript/no-explicit-any','--deny-warnings','--threads=2','packages','tests','apps/web/src','apps/web/vite.config.ts','vitest.config.ts','playwright.config.ts'],{stdio:'inherit'});console.log(lint.status,lint.signal,lint.error);process.exitCode=lint.status??1
}else{
const {startVitest}=await import('vitest/node')
const runner=await startVitest('test',process.argv.slice(2),{watch:false,config:false,minWorkers:1,maxWorkers:3,include:['tests/**/*.test.ts','{apps,packages}/**/src/**/*.test.ts']},{resolve:{alias},cacheDir:resolve('node_modules/vite-cache')})
await runner.close()
}
