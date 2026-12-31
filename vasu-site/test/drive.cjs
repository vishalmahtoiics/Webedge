const {chromium}=require('playwright');const assert=require('assert');
const P='http://127.0.0.1:4010/api/assistant';const set=b=>fetch(P+'/__set',{method:'POST',body:JSON.stringify(b)});const log=async()=>(await fetch(P+'/__log')).json();
(async()=>{const b=await chromium.launch({args:['--autoplay-policy=no-user-gesture-required']});const ctx=await b.newContext({viewport:{width:1100,height:760}});
 await ctx.route(/youtube\.com/,r=>r.fulfill({body:'yt'}));
 await ctx.addInitScript(()=>{
  window.webkitSpeechRecognition=window.SpeechRecognition=class{start(){window.rec=this;setTimeout(()=>this.onstart?.(),20)}abort(){setTimeout(()=>this.onend?.(),5)}};
  window.hear=(t,f)=>window.rec.onresult({resultIndex:0,results:[Object.assign([{transcript:t}],{isFinal:f})]});
  window.uttered=[];window.voiced=[];let cur;const V=(name,lang)=>({name,lang,voiceURI:name});const voices=[V('Google हिन्दी','hi-IN'),V('Microsoft Swara Online (Natural)','hi-IN'),V('Microsoft Hemant','hi-IN'),V('Microsoft Madhur Online (Natural)','hi-IN'),V('Google US English','en-US'),V('Microsoft Ravi','en-IN'),V('Microsoft Prabhat Online (Natural)','en-IN')];window.SpeechSynthesisUtterance=class{constructor(t){this.text=t}};Object.defineProperty(window,'speechSynthesis',{value:{getVoices:()=>voices,speak(u){uttered.push(u.text);voiced.push(u.voice?.name);cur=setTimeout(()=>{u.onstart?.();cur=setTimeout(()=>u.onend?.(),500)},10)},cancel(){clearTimeout(cur)}}});});
 const p=await ctx.newPage();p.setDefaultTimeout(6000);p.on('pageerror',e=>console.log('PAGEERR',e.message));p.on('console',m=>/Content Security|Uncaught/.test(m.text())&&console.log(m.text()));
 await p.goto('http://localhost:8098/talk/');await p.fill('#email','a@b.test');await p.fill('#password','wrong');await p.click('.v-button');await p.waitForSelector('text=The email or password is wrong.');
 await p.fill('#password','right');await p.click('.v-button');await p.waitForSelector('.v-mic');
 const c=await ctx.cookies();assert(c.length===1&&c[0].httpOnly&&c[0].secure&&c[0].sameSite==='Strict');assert.equal(await p.evaluate(()=>document.cookie),'');console.log('signed in');
 const h=()=>p.textContent('.v-status h1');const until=t=>p.waitForFunction(t=>document.querySelector('.v-status h1').textContent===t,t);
 // text, streamed
 await p.fill('textarea','tell me a story');await p.keyboard.press('Enter');await p.waitForFunction(()=>document.querySelector('.v-theirs p')?.textContent==='There was a small town by the sea.');await p.waitForFunction(()=>document.body.innerText.includes('climbed up'));await p.waitForTimeout(300);
 assert.equal(await p.locator('.v-mine').count(),1);assert.equal(await p.locator('.v-theirs').count(),1);console.log('streams, no duplicates after poll');
 // voice, barge-in
 await p.click('.v-mic');await until('Listening');await p.evaluate(()=>hear('tell me a story',true));await until('Speaking');await p.waitForTimeout(700);
 await p.evaluate(()=>hear('small town by the sea',false));assert.equal(await h(),'Speaking');await p.evaluate(()=>hear('ruko',true));await p.waitForTimeout(150);assert.equal(await h(),'Listening');
 let l=await log();const cancel=l.filter(x=>x.body?.type==='turn.cancel').at(-1);assert.equal(cancel.body.heard,1);console.log('barge-in, heard',cancel.body.heard);
 // confirm by voice
 await p.evaluate(()=>hear("Tell Ravi I'll be late",true));await p.waitForSelector('.v-confirm');await p.waitForTimeout(200);assert.equal(await p.locator('.v-notice').count(),0);
 await p.evaluate(()=>hear('haan',true));await p.waitForSelector('.v-action');console.log('approved:',(await p.locator('.v-theirs').last().innerText()).replace(/\n/g,' | '));
 await p.click('.v-mic');
 // tool
 const pop=ctx.waitForEvent('page');await p.fill('textarea','Play Arijit Singh on YouTube');await p.keyboard.press('Enter');await pop;await p.waitForSelector('text=Here are the results.');l=await log();assert.equal(l.find(x=>x.body?.type==='tool.result').body.ok,true);console.log('tool ok');
 // cloud voice
 await set({tts:'cloud',event:{type:'config',config:{...(await (await fetch(P+'/config',{headers:{authorization:'Bearer wed_secret'}})).json()),textToSpeech:'cloud'}}});await p.evaluate(()=>dispatchEvent(new Event('online')));await p.waitForTimeout(300);
 const before=await p.evaluate(()=>uttered.length);await p.click('.v-mic');await until('Listening');await p.evaluate(()=>hear('tell me a story',true));await until('Speaking');await until('Listening');assert.equal(await p.evaluate(()=>uttered.length),before);l=await log();assert.equal(l.filter(x=>x.p==='/speech').length,3);console.log('cloud voice, 3 sentences');await p.click('.v-mic');
 // another device acts, and an approval nobody answers
 await p.fill('textarea','lamp on my tablet');await p.keyboard.press('Enter');await p.waitForSelector('text=The tablet did it.',{timeout:9000});
 await p.fill('textarea','quick note to Ravi');await p.keyboard.press('Enter');await p.waitForSelector('.v-confirm');await p.waitForSelector('text=Okay, not sent.');assert.equal((await log()).filter(x=>x.body?.type==='confirm.result').at(-1).body.approved,false);assert.equal(await p.locator('.v-confirm').count(),0);console.log('waits for a device, unanswered approval is a no');
 // drop
 await p.fill('textarea','drop');await p.keyboard.press('Enter');await p.waitForSelector('.v-notice');console.log('drop:',await p.textContent('.v-notice'));
 // panel down and back
 await set({down:true});await p.evaluate(()=>dispatchEvent(new Event('online')));await p.waitForSelector('.v-dot:not([data-on])');await set({down:false});await p.waitForSelector('.v-dot[data-on=true]');console.log('reconnects');
 await p.click('nav button:nth-child(2)');await p.click('text=First talk');await p.waitForSelector('.v-mine');
 await p.click('nav button:nth-child(3)');await p.click('text=Coach');await p.waitForTimeout(200);
 await p.setViewportSize({width:390,height:844});await p.click('nav button:nth-child(1)');await p.waitForTimeout(300);assert(await p.evaluate(()=>document.documentElement.scrollWidth)<=390);
 // its name, from a page opened with the microphone already allowed
 await p.setViewportSize({width:1100,height:760});await ctx.grantPermissions(['microphone']);await p.reload();await p.waitForSelector('text=waiting for “Vasu”');await p.waitForTimeout(100);
 const lives=async()=>(await log()).filter(x=>x.body?.type==='user.message').map(x=>x.body.text);let n=(await lives()).length;
 await p.evaluate(()=>{hear('kal party hai kya',false);hear('kal party hai kya',true)});await p.waitForTimeout(200);assert.equal((await lives()).length,n);assert(!(await p.innerText('body')).includes('party'));
 await p.evaluate(()=>hear('Vasu',false));await until('Listening');await p.evaluate(()=>hear('Vasu',true));await p.waitForTimeout(150);assert.equal((await lives()).length,n);
 await p.evaluate(()=>hear('tell me a story',true));await until('Speaking');await p.evaluate(()=>hear('वासु',false));await until('Listening');await p.evaluate(()=>hear('वासु',true));
 await p.click('.v-mic');await p.waitForSelector('text=waiting for “Vasu”');await p.evaluate(()=>hear('hey Vasu play a song',true));await p.waitForTimeout(200);assert.equal((await lives()).at(-1),'play a song');
 await p.click('.v-mic');await p.click('text=Turn off');await p.waitForSelector('text=waiting for “Vasu”',{state:'detached'});await p.click('nav button:nth-child(3)');await p.uncheck('.v-check input');await p.reload();await p.waitForSelector('.v-mic');await p.waitForTimeout(300);assert.equal(await p.locator('text=waiting for').count(),0);console.log('wakes by name, keeps nothing else, can be switched off');
 // voices: male, natural, one per script, and their own pick is kept
 await set({tts:'device'});await p.reload();await p.waitForSelector('.v-mic');assert(!/Friend|connected/i.test(await p.textContent('.v-stage')));await p.click('nav button:nth-child(3)');
 for(const i of [0,1])await p.locator('text=Play sample').nth(i).click();const last=()=>p.evaluate(()=>voiced.at(-1));assert.deepEqual((await p.evaluate(()=>voiced.slice(-2))),['Microsoft Madhur Online (Natural)','Microsoft Prabhat Online (Natural)']);
 await p.selectOption('#voice-hi','Microsoft Hemant');assert.equal(await last(),'Microsoft Hemant');await p.reload();await p.waitForSelector('.v-mic');await p.click('nav button:nth-child(3)');assert.equal(await p.inputValue('#voice-hi'),'Microsoft Hemant');await p.locator('#voice-hi').scrollIntoViewIfNeeded();await p.screenshot({path:'/tmp/voices.png'});console.log('male voice per script, own pick kept');
 // proxy refuses
 const r=await p.evaluate(async()=>{const f=(m,u,h)=>fetch(u,{method:m,headers:h}).then(r=>r.status);return [await f('GET','/api/config',{}),await f('GET','/api/devices',{'X-Vasu':'1'}),await f('DELETE','/api/conversations/..%2Fdevices',{'X-Vasu':'1'}),await f('POST','/api/pair',{'X-Vasu':'1'})]});assert.deepEqual(r,[403,404,404,404]);console.log('proxy refuses',r.join());
 // removed
 await set({removed:true});await p.evaluate(()=>dispatchEvent(new Event('online')));await until('Signed out');await set({removed:false});await p.reload();await p.waitForSelector('.v-mic');
 await p.click('nav button:nth-child(3)');await p.click('text=Sign out of this browser');await p.waitForURL('http://localhost:8098/');assert.equal((await ctx.cookies()).length,0);
 await b.close();console.log('ALL OK')})().catch(e=>{console.error('FAIL',e.message);process.exit(1)});
