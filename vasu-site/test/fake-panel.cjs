// Fake panel: the agreed API, scripted answers.
const http=require('http');let events=[],turn=null,n=0,removed=false,down=false;const log=[];
const cfg={enabled:true,ready:true,assistantName:'Vasu',ownerName:'Meera Rao',preferredName:null,language:'en-IN',speechToText:'device',textToSpeech:'device',persona:{id:'p1',name:'Friend',voiceGender:'FEMALE',speed:1,pitch:1},personas:[{id:'p1',name:'Friend',description:'Warm',voiceGender:'FEMALE'},{id:'p2',name:'Coach',description:'Brisk',voiceGender:'MALE'}]};
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const saved=(role,content,actions=null)=>{const m={id:'m'+ ++n,conversationId:'c1',role,content,interrupted:false,actions,createdAt:new Date().toISOString()};msgs.push(m);events.push({type:'message.saved',message:m});return m.id};const msgs=[];
http.createServer(async(q,s)=>{let b='';for await(const c of q)b+=c;const u=new URL(q.url,'http://x');const p=u.pathname.replace('/api/assistant','');const body=b?JSON.parse(b):null;
 if(p==='/__log'){return s.end(JSON.stringify(log))}if(p==='/__set'){if('removed'in body)removed=body.removed;if('down'in body)down=body.down;if(body.tts)cfg.textToSpeech=body.tts;if(body.event)events.push(body.event);return s.end()}
 log.push({m:q.method,p,body,auth:q.headers.authorization,x:q.headers['x-assistant-token']});
 const j=(c,o)=>{s.writeHead(c,{'content-type':'application/json'});s.end(JSON.stringify(o))};
 if(down)return q.socket.destroy();
 if(p==='/login')return body.password==='right'?j(200,{deviceToken:'wed_secret',deviceId:'d1'}):j(401,{error:{code:'INVALID_CREDENTIALS',message:'The email or password is wrong.'}});
 if(removed||q.headers.authorization!=='Bearer wed_secret')return j(401,{error:{code:'UNAUTHENTICATED',message:'no'}});
 if(p==='/config')return j(200,cfg);
 if(p==='/poll'){const a=+(u.searchParams.get('after')??events.length);return j(200,{events:[{type:'devices',devices:[{id:'d1',name:'Chrome on Linux',model:null,online:true,lastSeenAt:null}],thisDeviceId:'d1'},...events.slice(a)],cursor:String(events.length)})}
 if(p==='/conversations')return j(200,{items:[{id:'c1',title:'First talk',deviceName:'Tablet',lastMessageAt:new Date().toISOString()}]});
 if(p==='/conversations/c1')return q.method==='DELETE'?(s.writeHead(204),s.end()):j(200,{messages:msgs});
 if(p==='/profile'){cfg.persona=cfg.personas.find(x=>x.id===body.personaId);events.push({type:'config',config:cfg});return j(200,{})}
 if(p==='/devices/d1'){s.writeHead(204);return s.end()}
 if(p==='/speech'){const r=8000,l=4000,w=Buffer.alloc(44+l*2);w.write('RIFF');w.writeUInt32LE(36+l*2,4);w.write('WAVEfmt ',8);w.writeUInt32LE(16,16);w.writeUInt16LE(1,20);w.writeUInt16LE(1,22);w.writeUInt32LE(r,24);w.writeUInt32LE(r*2,28);w.writeUInt16LE(2,32);w.writeUInt16LE(16,34);w.write('data',36);w.writeUInt32LE(l*2,40);s.writeHead(200,{'content-type':'audio/mpeg'});return s.end(w)}
 if(p==='/live'){s.writeHead(200,{'content-type':'application/x-ndjson'});const o=x=>s.write(JSON.stringify(x)+'\n');
  let mine=turn;const done=(t,a)=>{const id=saved('ASSISTANT',t,a);o({type:'turn.done',turnId:mine.id,conversationId:'c1',messageId:id,text:t,interrupted:false});s.end()};
  if(body.type==='user.message'){mine=turn={id:body.turnId,speak:body.speak};const uid=saved('USER',body.text);o({type:'turn.started',turnId:turn.id,conversationId:'c1',userMessageId:uid});
   if(/Ravi/.test(body.text)){o({type:'confirm.request',turnId:turn.id,callId:'k1',capability:'x',summary:'Send Ravi on WhatsApp: “I’ll be late”',expiresInMs:/quick/.test(body.text)?600:6e4});return s.end()}
   if(/lamp/.test(body.text)){mine.asks=0;o({type:'turn.waiting',turnId:mine.id});return s.end()}
   if(/YouTube/.test(body.text)){o({type:'tool.call',callId:'k2',name:'play_media',args:{query:'Arijit Singh'},approved:true,requestedBy:null});return s.end()}
   if(/drop/.test(body.text)){o({type:'turn.delta',turnId:turn.id,text:'Half a'});await wait(100);return s.destroy()}
   const S=['There was a small town by the sea.','Its lamp never went out.','One night a child climbed up.'];
   for(let i=0;i<3;i++){if(mine.cancelled){o({type:'turn.done',turnId:mine.id,conversationId:'c1',messageId:saved('ASSISTANT',S.slice(0,i).join(' ')),text:S.slice(0,i).join(' '),interrupted:true});return s.end()}o({type:'turn.delta',turnId:mine.id,text:(i?' ':'')+S[i]});if(turn.speak)o({type:'speak',turnId:mine.id,index:i,text:S[i],cloud:cfg.textToSpeech==='cloud'});await wait(300)}return done(S.join(' '))}
  if(body.type==='turn.cancel'){if(turn?.id===body.turnId)turn.cancelled=true;return s.end()}
  if(body.type==='confirm.result'){o({type:'turn.delta',turnId:turn.id,text:body.approved?'Sent.':'Okay, not sent.'});return done(body.approved?'Sent.':'Okay, not sent.',[{name:'x',summary:'Message Ravi',outcome:body.approved?'done':'declined'}])}
  if(body.type==='turn.resume'){if(++turn.asks<2){o({type:'turn.waiting',turnId:turn.id});return s.end()}return done('The tablet did it.')}
  if(body.type==='tool.result'&&body.callId==='k2')return done('Here are the results.',[{name:'play',summary:'Play “Arijit Singh”',outcome:'done'}]);
  return s.end()}
 j(404,{error:{code:'RESOURCE_NOT_FOUND',message:'none'}})}).listen(4010);
