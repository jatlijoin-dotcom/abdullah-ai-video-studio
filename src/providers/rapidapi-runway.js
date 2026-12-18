'use strict';
/** RapidAPI RunwayML (fortunehoppers) adapter. Env: RAPIDAPI_KEY.
 * Host runwayml.p.rapidapi.com; POST /generate/text (live-verified 18 Dec 2026),
 * GET /status?uuid=. Free Basic plan: 5 generations/month.
 * No Urdu dialogue audio; pipeline adds voiceover/music. */
const fs=require('fs'),path=require('path');
const {randomUUID}=require('node:crypto');
const axios=require('axios');
const {VideoProvider,ProviderError,sleep,imageToDataUri,downloadToFile}=require('./base');
const HOST='runwayml.p.rapidapi.com';
class RapidApiRunwayProvider extends VideoProvider{
 get name(){return 'rapidapi-runway';}
 get capabilities(){return{supportsReferenceImage:true,maxClipSeconds:10,supportsAudio:false,native4K:false};}
 estimateCostSeconds(){return{amount:0,currency:'USD',note:'RapidAPI Basic free plan: 5 video generations/month, then plan limits apply. Verify at https://rapidapi.com/fortunehoppers/api/runwayml/pricing'};}
 _client(key){return axios.create({baseURL:`https://${HOST}`,headers:{'X-RapidAPI-Key':key,'X-RapidAPI-Host':HOST,'Content-Type':'application/json'},timeout:30000});}
 async generateClip({scenePrompt,referenceImagePath,aspect='9:16',durationSec=5,outDir}){
  const client=this._client(this.requireKey('RAPIDAPI_KEY'));
  const time=durationSec>5?10:5;
  const vertical=aspect==='9:16';
  let data;
  try{
   if(referenceImagePath){
    const res=await client.post('/generate/image',{img_prompt:imageToDataUri(referenceImagePath),text_prompt:scenePrompt,model:'gen3',time});
    data=res.data;
   }else{
    const res=await client.post('/generate/text',{text_prompt:scenePrompt,model:'gen2',width:vertical?768:1344,height:vertical?1344:768,motion:5,time:4});
    data=res.data;
   }
  }catch(err){throw new ProviderError('PROVIDER_ERROR',`RapidAPI Runway request failed: ${msg(err)}`);}
  const uuid=data&&(data.uuid||data.id||data.task_id||(data.data&&data.data.uuid));
  if(!uuid)throw new ProviderError('PROVIDER_ERROR',`RapidAPI Runway returned no uuid: ${JSON.stringify(data).slice(0,300)}`);
  const started=Date.now();
  for(;;){
   const st=await this._status(client,uuid);
   const status=String(st.status||'').toLowerCase();
   if(status==='success'||status==='succeeded'||status==='complete'||status==='completed'){
    const url=st.url||st.video_url||st.output_url||(st.data&&st.data.url);
    if(!url)throw new ProviderError('PROVIDER_ERROR','RapidAPI Runway succeeded but returned no video URL.');
    await fs.promises.mkdir(outDir,{recursive:true});
    const dest=path.join(outDir,`rapidapi-runway-${randomUUID()}.mp4`);
    await downloadToFile(url,dest);
    return{clipPath:dest,providerJobId:uuid,durationSec:referenceImagePath?time:4,status:'complete'};
   }
   if(status==='failed'||status==='error')throw new ProviderError('PROVIDER_ERROR',`RapidAPI Runway generation failed: ${st.error||st.message||'unknown'}`);
   if(Date.now()-started>3*60*1000) // 3 min se zyada latkay to local engine par fallbackthrow new ProviderError('PROVIDER_TIMEOUT',`RapidAPI Runway timed out (uuid ${uuid}).`);
   await sleep(8000);
  }
 }
 async _status(client,uuid){
  try{const res=await client.get('/status',{params:{uuid}});return res.data&&res.data.data?{...res.data,...res.data.data}:res.data;}
  catch(err){throw new ProviderError('PROVIDER_ERROR',`RapidAPI Runway status failed: ${msg(err)}`);}
 }
 async checkStatus(uuid){
  const st=await this._status(this._client(this.requireKey('RAPIDAPI_KEY')),uuid);
  const s=String(st.status||'').toLowerCase();
  if(['success','succeeded','complete','completed'].includes(s))return{status:'complete',output:st.url};
  if(['failed','error'].includes(s))return{status:'failed',error:st.error||st.message};
  return{status:'processing'};
 }
}
function msg(err){return err.response?`HTTP ${err.response.status}: ${JSON.stringify(err.response.data).slice(0,300)}`:(err.message||String(err));}
module.exports={RapidApiRunwayProvider};
