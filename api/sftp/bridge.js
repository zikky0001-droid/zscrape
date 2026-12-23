import crypto from 'node:crypto';
import { requireAdmin } from '../../lib/auth.js';
import { withSftpConnection, sftpEnsureDir, sftpWriteFile, sftpReadFile, sftpReadDir, sftpExists, sftpRename } from '../../lib/sftp.js';

const ROOT='/devzikky-worker';
const json=(buffer)=>JSON.parse(buffer.toString('utf8'));
const safeId=value=>/^[a-f0-9-]{16,64}$/i.test(String(value||''));
function sign(payload){ const key=process.env.KEY||''; if(key.length<32) throw new Error('Vercel KEY must contain at least 32 characters.'); return crypto.createHmac('sha256',key).update(JSON.stringify(payload)).digest('hex'); }
async function readJson(sftp,file,fallback){ if(!(await sftpExists(sftp,file))) return fallback; return json(await sftpReadFile(sftp,file)); }
export default async function handler(req,res){
 if(req.method!=='POST')return res.status(405).json({error:'Method not allowed.'}); if(!requireAdmin(req,res))return;
 const body=req.body||{}, panel=body.panel||{}, action=String(body.action||'');
 if(!panel.host||!panel.username||!panel.password||!panel.hostFingerprint)return res.status(400).json({error:'SFTP details and a verified host fingerprint are required.'});
 try{
  const result=await withSftpConnection({host:panel.host,port:Number(panel.port||2022),username:panel.username,password:panel.password,trustedFingerprint:panel.hostFingerprint,timeoutMs:15000},async sftp=>{
   const base=`${ROOT}`; const dirs=['queue/incoming','queue/processing','queue/accepted','queue/controls','state','results','logs'];
   for(const dir of dirs) await sftpEnsureDir(sftp,`${base}/${dir}`);
   if(action==='status') return await readJson(sftp,`${base}/state/status.json`,{status:'unknown',reason:'Worker status has not been published yet.'});
   if(action==='jobs') { const data=await readJson(sftp,`${base}/state/jobs.json`,{jobs:[]}); return {jobs:data.jobs||[],updatedAt:data.updatedAt||null}; }
   if(action==='create'){
    const p=body.payload||{}; if(!p.id||!p.url||!['puppeteer','playwright'].includes(p.engine))throw new Error('Invalid job request.');
    const envelope={payload:p,signature:sign(p)}; const file=`${base}/queue/incoming/${p.id}.json`; const temp=`${file}.uploading`;
    if(await sftpExists(sftp,file))throw new Error('A job with this ID already exists.');
    await sftpWriteFile(sftp,temp,Buffer.from(JSON.stringify(envelope))); await sftpRename(sftp,temp,file);
    return {job:{...p,status:'queued',createdAt:new Date().toISOString()},message:'Job delivered to the selected panel queue.'};
   }
   if(action==='cancel'){
    if(!safeId(body.id))throw new Error('Invalid job ID.');
    const control=`${base}/queue/controls/${body.id}.cancel`; const temp=`${control}.uploading`; await sftpWriteFile(sftp,temp,Buffer.from('cancel')); await sftpRename(sftp,temp,control);
    return {job:{id:body.id,status:'cancellation_requested'}};
   }
   if(action==='retry'){
    if(!safeId(body.id))throw new Error('Invalid job ID.');
    const old=await readJson(sftp,`${base}/results/${body.id}.json`,null);
    if(!old?.job || !['failed','interrupted','cancelled'].includes(old.job.status)) throw new Error('Only failed, interrupted or cancelled jobs can be retried.');
    const payload={id:crypto.randomUUID(),url:old.job.url,engine:old.job.engine,options:old.job.options||{},retryOf:body.id,createdAt:new Date().toISOString()};
    const envelope={payload,signature:sign(payload)}; const file=`${base}/queue/incoming/${payload.id}.json`; const temp=`${file}.uploading`;
    await sftpWriteFile(sftp,temp,Buffer.from(JSON.stringify(envelope))); await sftpRename(sftp,temp,file);
    return {job:{...payload,status:'queued'},message:'Retry delivered to the selected panel.'};
   }
   if(action==='job'){
    if(!safeId(body.id))throw new Error('Invalid job ID.');
    const file=`${base}/results/${body.id}.json`; return await readJson(sftp,file,{job:null,events:[],pending:true});
   }
   if(action==='logs'){
    const file=`${base}/logs/worker.log`; if(!(await sftpExists(sftp,file)))return {lines:[]};
    const content=(await sftpReadFile(sftp,file)).toString('utf8'); return {lines:content.split('\n').filter(Boolean).slice(-200)};
   }
   if(action==='test'){
    const listing=await sftpReadDir(sftp,'.'); return {ok:true,visibleEntries:listing.length,workerRootExists:await sftpExists(sftp,ROOT)};
   }
   throw new Error('Unsupported SFTP bridge action.');
  });
  return res.status(200).json(result);
 }catch(error){return res.status(400).json({error:String(error.message||error).slice(0,500)});}
}
