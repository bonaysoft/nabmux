import assert from 'node:assert/strict'
import {writeFileSync} from 'node:fs'
import {runnerImport} from 'vite'

const {module:{default:app}}=await runnerImport('./server/worker.ts',{configFile:false,envDir:false})
const {module:{sourceId}}=await runnerImport('./server/torznab.ts',{configFile:false,envDir:false})
const {module:{protocols}}=await runnerImport('./server/auth.ts',{configFile:false,envDir:false})
const {module:{kindNames}}=await runnerImport('./server/torznab.ts',{configFile:false,envDir:false})
const {module:{apiVersion:version}}=await runnerImport('./server/anynab.ts',{configFile:false,envDir:false})
const string={type:'string'}
const param=(name,schema=string,required=false,location='query')=>({name,in:location,schema,required})
const header={schema:string}
const reply=(description,content,headers={})=>({description,headers:{'Request-Id':header,...headers},content})
const problem={type:'object',required:['type','title','status','detail','instance'],properties:{type:string,title:string,status:{type:'integer'},detail:string,instance:string}}
const errors=(...statuses)=>Object.fromEntries(statuses.map(status=>[status,reply('Request failed',{'application/problem+json':{schema:problem}},status===401?{'WWW-Authenticate':header}:{})]))
const audio={'audio/*':{},'application/octet-stream':{}}
const releaseId={type:'string',maxLength:512,description:'Opaque, and the same for the same release across searches.'}
const integer={type:'integer'},number={type:'number'},time={type:'string',format:'date-time'}
const apiVersion=param('API-Version',{type:'string',enum:[version]},false,'header')
const manifest={type:'object',required:['id','name','version','apiVersions','auth','config','protocols','searches','reach','releaseLookup'],properties:{
  id:string,name:string,version:string,description:string,homepage:string,apiVersions:{type:'array',items:string},auth:{const:'bearer'},
  config:{type:'array',maxItems:0},protocols:{type:'array',items:{type:'string',enum:[...protocols]}},
  searches:{type:'object',additionalProperties:{type:'array',items:string}},
  shares:{type:'object',required:['providers'],properties:{providers:{type:'array',items:{type:'object',required:['id','name'],properties:{id:string,name:string}}}}},reach:{const:'aggregator'},releaseLookup:{const:true}}}
const release={type:'object',required:['id','protocol','title','kind','source'],properties:{
  id:releaseId,protocol:{type:'string',enum:[...protocols]},title:string,kind:{type:'string',enum:[...kindNames]},size:integer,publishedAt:time,
  source:{type:'object',required:['id','name'],properties:{id:string,name:string,url:string}},infoUrl:string,expiresAt:time,
  requiresAction:{type:'string',enum:['thanks','comment','login']},
  torrent:{type:'object',properties:{magnetUri:string,torrentUrl:string,infoHash:string,seeders:integer,leechers:integer,grabs:integer,
    downloadFactor:number,uploadFactor:number,minimumRatio:number,minimumSeedSeconds:integer,
    selection:{type:'object',required:['type'],properties:{type:{type:'string',enum:['file','range']},fileIndex:integer,md5:string,fileName:string,
      offset:integer,length:integer,offsetBase:{type:'string',enum:['file','torrent']},archive:string,headerLength:integer,filePath:string}}}},
  file:{type:'object',required:['url'],properties:{url:string,contentType:string,fileName:string,
    quality:{type:'string',enum:['lossless','high','standard']},durationMs:integer}},
  share:{type:'object',required:['provider','url','verifiedAt'],properties:{provider:string,url:string,passcode:string,name:string,
    shareKind:{type:'string',enum:['file','folder','collection']},files:integer,verifiedAt:time}}}}
const downloadHeaders={'Content-Disposition':header,'Content-Length':{schema:{type:'integer'}},'Accept-Ranges':header}
const paths={
  '/api':{get:{
    operationId:'getFeed',summary:'Discover capabilities or search for torrents',tags:['Torznab'],
    description:'Returns torrents and magnets only; recordings and cloud shares are served by Anynab. t=caps advertises enabled capabilities by instance. t=movie and t=tvsearch filter titles with q within the requested categories. Only tvsearch accepts season and ep. Use t=music or t=search with q or a combination of artist, album and track (1–160 characters). source filters by platform or UUID. indexer selects an exact saved ID. t=search includes public, semi-private and private trackers and public Telegram channels. Authenticated tracker results omit upstream URLs and magnets. Sign in again on the indexer if its session expires. cat accepts comma-separated Torznab category IDs. Items carry available details, date, byte size, categories, seeders, leechers and magneturl. Optional downloadvolumefactor and uploadvolumefactor attributes give traffic multipliers. A download factor of 0 means freeleech and an upload factor of 2 means double upload credit. t=music with album and no track requests whole releases from music trackers, with a track it requests songs from music trackers. Use t=book for ebooks and t=search with cat=3030 for audiobooks. Routing v1 lists enabled release kinds in kinds and the batch size in batchSize. Start at batch=0 for up to three peers per group. Specialist private trackers precede general private and public sources. Follow X-Next-Batch until absent. Omit batch for a fresh search. Cooling sources are skipped. A key that does not allow torrents receives no items. Deduplicate by guid across batches. For magnets use magneturl. A book item whose torrent holds the work in one file or a byte range carries selectiontype and the fields that name that part: fileindex, md5, filename, offset, length, archive, headerlength, offsetbase and filepath. A requiresaction attribute (thanks, comment, login) indicates interactive administrator confirmation. A partial response names failed catalogues in X-Failed-Sources.',
    security:[{clientKey:[]},{queryKey:[]}],
    parameters:[
      param('t',{type:'string',enum:['caps','music','search','movie','tvsearch','book']},true),
      ...['q','artist','album','track'].map(k=>param(k)),
      param('source',{oneOf:[{type:'string',enum:sourceId.options},{type:'string',format:'uuid'}]}),
      ...['season','ep'].map(k=>param(k,{type:'string',pattern:'^[0-9]{1,4}$'})),
      param('indexer',{oneOf:[{type:'string',enum:sourceId.options},{type:'string',format:'uuid'}]}),param('cat',{type:'string',pattern:'^[0-9]{4}(,[0-9]{4}){0,30}$'}),
      param('batch',{type:'integer',minimum:0,maximum:10000}),param('offset',{type:'integer',minimum:0,default:0}),param('limit',{type:'integer',minimum:1,maximum:300,default:100})
    ],
    responses:{200:reply('Capabilities or releases',{'application/xml':{schema:string},'application/rss+xml':{schema:string}},{'X-Next-Batch':header,'X-Failed-Sources':header}),...errors(400,401,409,502,503)}
  }},
  '/anynab/manifest':{get:{
    operationId:'getManifest',summary:'Describe the Anynab addon',tags:['Anynab'],
    description:'Needs no key. With a key, protocols are those the key allows and the enabled sources serve, and searches lists the parameters honoured for each kind the enabled sources supply.',
    security:[{},{clientKey:[]}],parameters:[apiVersion],
    responses:{200:reply('Manifest',{'application/json':{schema:manifest}}),...errors(400,401)}
  }},
  '/anynab/releases':{get:{
    operationId:'listReleases',summary:'Search releases of every protocol',tags:['Anynab'],
    description:'kind is required with any descriptive field. Parameters the manifest does not list for the kind, such as identifiers, are ignored. Each page searches the next sources in Torznab batch order; follow pagination.nextCursor, also given in the Link header, until absent. A cursor lasts 15 minutes and belongs to one search. failedSources names the sources that failed for this page.',
    security:[{clientKey:[]}],
    parameters:[apiVersion,param('kind',{type:'string',enum:[...kindNames]}),param('q',{type:'string',maxLength:160}),
      ...['title','artist','album','track','author'].map(k=>param(k,{type:'string',maxLength:160})),
      param('year',{type:'string',pattern:'^[0-9]{1,4}$'}),param('season',{type:'string',pattern:'^[0-9]{1,4}$'}),param('episode',{type:'string',pattern:'^[0-9]{1,4}$'}),
      ...['imdbId','tmdbId','tvdbId','musicbrainzReleaseGroupId','musicbrainzRecordingId','isbn'].map(k=>param(k)),
      param('protocol',{type:'string',pattern:'^[a-z]+(,[a-z]+)*$'}),
      param('provider',{type:'string',pattern:'^[a-z0-9]+(,[a-z0-9]+)*$',description:'Comma-separated cloud drive provider ids declared in the manifest under shares.providers. Cloud shares on other drives are left out; releases of other protocols are unaffected.'}),param('cursor')],
    responses:{200:reply('A page of releases',{'application/json':{schema:{type:'object',required:['items','pagination','failedSources'],properties:{
      items:{type:'array',items:release},pagination:{type:'object',properties:{nextCursor:string}},failedSources:{type:'array',items:string}}}}},{Link:header}),...errors(400,401,502,503)}
  }},
  '/anynab/releases/{releaseId}':{get:{
    operationId:'getRelease',summary:'Look up one release with fresh links',tags:['Anynab'],
    description:'Returns the release as a search would now, with every field and current values such as seeders and leechers, read again from its source. 404 when the source no longer lists it.',
    security:[{clientKey:[]}],parameters:[apiVersion,param('releaseId',releaseId,true,'path')],
    responses:{200:reply('Release',{'application/json':{schema:release}}),...errors(400,401,404,502,503)}
  }},
  '/dl/{token}':{get:{
    security:[],operationId:'getAudio',summary:'Fetch an authorized recording, torrent or magnet redirect',tags:['Delivery'],
    description:'Treat the entire signed URL as a secret. Refresh by searching again after 15 minutes or a provider account change. Tagged files are served in full.',
    parameters:[param('token',string,true,'path'),param('Range',string,false,'header')],
    responses:{200:reply('Recording, torrent or approval page',{'text/html':{schema:string},...audio,'application/x-bittorrent':{}},downloadHeaders),302:reply('Magnet URI',undefined,{Location:header}),206:reply('Byte range',audio,{...downloadHeaders,'Content-Range':header}),...errors(401,404,409,410,416,502,503)}
  },post:{
    operationId:'createTorrentApproval',summary:'Confirm a single tracker action and fetch its torrent',tags:['Delivery'],
    security:[{adminSession:[]}],parameters:[param('token',string,true,'path'),param('Origin',string,true,'header')],
    requestBody:{required:true,content:{'application/x-www-form-urlencoded':{schema:{oneOf:['thanks','comment','login'].map(action=>{
      const keys=action==='login'?['username','password']:action==='comment'?['comment']:[]
      return {type:'object',additionalProperties:false,required:['action',...keys],properties:{action:{const:action},...Object.fromEntries(keys.map(k=>[k,string]))}}
    })}}}},
    responses:{200:reply('Torrent',{'application/x-bittorrent':{}}),...errors(400,401,403,409,410,502,503)}
  }}
}
const actual=app.routes.filter(r=>r.method!=='ALL'&&!['/admin/','/auth/','/health','/cookiecloud/'].some(prefix=>r.path.startsWith(prefix))).map(r=>r.method+' '+r.path.replace(/:(\w+)/g,'{$1}'))
assert.deepEqual(actual.sort(),Object.entries(paths).flatMap(([path,ops])=>Object.keys(ops).map(op=>op.toUpperCase()+' '+path)).sort())
const contract={openapi:'3.1.0',info:{title:'Resource index',version:'2.0.0'},paths,components:{securitySchemes:{
adminSession:{type:'apiKey',in:'cookie',name:'__Host-index'},clientKey:{type:'http',scheme:'bearer'},queryKey:{type:'apiKey',in:'query',name:'apikey'}
}}}
writeFileSync(process.argv[2]??'docs/index-protocol.json',JSON.stringify(contract,null,2)+'\n')
