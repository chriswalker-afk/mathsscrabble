import {ONLINE_API} from './online-config.js';
import {isRoomCode,loadRoomSession,saveRoomSession,forgetRoomSession} from './online-session.js';
import {SIZE,CENTER,coords,pos,bonusAt,inspectPlacement,scoreMove,
  BLANK_KINDS,isBlank,reorderRack,freeExchangeReason} from './engine.js';
import {buildScoringCeremony,ceremonyDurationMs} from './score-ceremony.js';
import {enableTileDrag,wasDragClick} from './pointer-drag.js';
import {shuffleAvailableRack} from './rack-shuffle.js';
import {initBoardZoom} from './board-zoom.js';
import {paintFeedback,connectionFeedback} from './mission-feedback.js';
import {PILOT_PRESET_NAMES,defaultPilotAlien,alienFromStorage,getSavedPilotAlien,
  nextRandomPilotAlien,pilotProfileEqual,safePilotAlien} from './alien/profiles.js';
import {loadPilotArtwork,paintPilotAvatar} from './alien/badges.js';
import {TILE_SET_STORAGE_KEY,TILE_SET_BY_ID,normalizeTileSet,hasBracketPair,kitRackSize} from './tile-sets.js';
import {renderTileFace,tileFaceClass} from './tile-face.js';
import {CALLOUTS,CALLOUT_BY_ID,CALLOUT_DISPLAY_MS,visibleCallouts,isCalloutUnlocked} from './online-callouts.js';
import {pilotAchievements} from './achievements/engine.js';
import {getAchievement} from './achievements/catalog.js';
import {loadAchievementStore} from './achievements/storage.js';
import {bindOnlineRoom,loadOnlineBinding,ingestOnlineEvidence} from './achievements/online-adapter.js';
import {loadPilots} from './achievements/pilots.js';
import {ensureActivePilot} from './achievements/auto-pilot.js';
import {achievementRevealMarkup,showAchievementToast} from './achievements/celebration.js';

const $=id=>document.getElementById(id);
const EMPTY_BOARD=Array(SIZE*SIZE).fill(null);
const state={
 view:null,code:null,token:null,pending:{},order:[],rackOrder:[],
 selected:null,swapping:false,swapIds:new Set(),busy:false,entering:false,
 ws:null,connection:'offline',lastSocketSignal:0,lastRevision:0,reconnectDelay:2500,
 reconnectTimer:null,refreshing:false,wantedRevision:0,ceremony:null,focusIndex:pos(CENTER,CENTER),
 lastResultRevision:0,shownResults:false,pendingRequest:null,notice:'',
 lastCalloutId:null,calloutTimer:null,lastErrorAt:0,pendingOnlineAwards:[]
};
const storage=(()=>{try{return localStorage;}catch{return null;}})();
ensureActivePilot(storage);
state.alienDraft=alienFromStorage(storage,0);
function updateOnlineAwardLabel(){
 const label=$('online-achievement-status');
 if(!label)return;
 const profiles=loadPilots(storage).registry;
 const linked=state.view?loadOnlineBinding(storage,state.view):null;
 const id=state.view?linked?.pilotId:profiles.activeId;
 const profile=profiles.pilots.find(p=>p.id===id);
 label.textContent=profile?
   '✦ Achievements for '+profile.name+' · '+(state.view?'this room':'your next room'):
   '✦ Guest · no saved achievement progress. Create or select a pilot in the Hangar.';
}
const requestedKit=new URLSearchParams(location.search).get('tiles');
$('online-tile-kit').value=normalizeTileSet(requestedKit||storage?.getItem(TILE_SET_STORAGE_KEY));
const describeSelectedKit=()=>{
 const kit=TILE_SET_BY_ID[$('online-tile-kit').value];
 $('online-create-kit-info').textContent=kit.short+' · '+kit.desc+
   ' All players use this kit.';
};
$('online-tile-kit').addEventListener('change',()=>{
 try{storage?.setItem(TILE_SET_STORAGE_KEY,$('online-tile-kit').value);}catch{}
 describeSelectedKit();
});
describeSelectedKit();
function renderPilotPicker(){
 const alien=state.alienDraft;
 paintPilotAvatar($('online-own-alien'),alien,me()?.index??0,{size:68,framing:'bust'});
 const lobby=state.view?.phase==='lobby';
 $('online-alien-subtitle').textContent=lobby?
  (pilotProfileEqual(alien,state.view.you.avatar)?
   'Your alien is visible to everyone in this room.':'Choose an alien to update your seat.') :
   'Your alien joins the room with you. You can edit it first.';
 for(const button of $('online-alien-presets').querySelectorAll('button[data-preset]')){
  const id=button.dataset.preset;
  const i=PILOT_PRESET_NAMES.indexOf(id);
  paintPilotAvatar(button.querySelector('.alien-player-avatar'),
    defaultPilotAlien(i),i,{size:35,framing:'portrait'});
  button.setAttribute('aria-pressed',String(pilotProfileEqual(alien,
   defaultPilotAlien(i))));
  button.disabled=state.busy;
 }
 for(const id of ['online-alien-random','online-alien-saved'])$(id).disabled=state.busy;
}
async function selectOnlineAlien(profile){
 if(state.busy)return;
 state.alienDraft=safePilotAlien(profile,me()?.index??0);
 renderPilotPicker();
 if(state.view?.phase==='lobby'){
  const result=await mutate('profile',{avatar:state.alienDraft});
  if(!result){
   state.alienDraft=safePilotAlien(state.view.you.avatar,me()?.index??0);
   $('online-alien-note').textContent='Room update failed. Your previous alien is still selected.';
  }else $('online-alien-note').textContent='Your alien is now visible to the other pilots!';
  renderPilotPicker();
 }else $('online-alien-note').textContent='Alien chosen! You can now create or join a room.';
}
function initOnlineAlienPicker(){
 const region=$('online-alien-presets');
 for(const [i,id] of PILOT_PRESET_NAMES.entries()){
  const button=document.createElement('button');button.type='button';
  button.dataset.preset=id;button.setAttribute('aria-label','Choose '+id+' alien');
  const portrait=document.createElement('span');
  paintPilotAvatar(portrait,defaultPilotAlien(i),i,{size:35,framing:'portrait'});
  const title=document.createElement('span');title.textContent=id[0].toUpperCase()+id.slice(1);
  button.append(portrait,title);
  button.onclick=()=>void selectOnlineAlien(defaultPilotAlien(i));
  region.append(button);
 }
 $('online-alien-random').onclick=()=>void selectOnlineAlien(nextRandomPilotAlien(state.alienDraft));
 $('online-alien-saved').onclick=()=>{
  const saved=getSavedPilotAlien(storage);
  if(!saved){
   $('online-alien-note').textContent='No saved alien yet. Save one in Alien Lab then use this button.';
   return;
  }
  void selectOnlineAlien(saved);
 };
 renderPilotPicker();
}
const safeText=value=>String(value??'').replace(/&/g,'&amp;').replace(/</g,'&lt;')
  .replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
const formatTime=ms=>{
 const seconds=Math.max(0,Math.ceil(ms/1000));
 return String(Math.floor(seconds/60)).padStart(2,'0')+':'+String(seconds%60).padStart(2,'0');
};
const current=()=>state.view?.match;
const me=()=>state.view?.you;
const canArrangeRack=()=>state.view?.phase==='playing'&&Boolean(current())&&!state.busy;
const ownsTurn=()=>state.view?.phase==='playing'&&current()?.current===me()?.index;
const myTurn=()=>canArrangeRack()&&!state.ceremony&&ownsTurn();
const recentCallouts=()=>visibleCallouts(current()?.callouts);
// Each pilot's message expires individually, even on a restored room.
function scheduleCalloutExpiry(){
 if(state.calloutTimer)clearTimeout(state.calloutTimer);
 state.calloutTimer=null;
 const visible=recentCallouts();
 if(!visible.length){
  $('online-callout-live').textContent='';
  return;
 }
 const firstExpiry=Math.min(...visible.map(x=>x.at+CALLOUT_DISPLAY_MS));
 state.calloutTimer=setTimeout(()=>{
  state.calloutTimer=null;
  if(!state.view)return;
  renderStandings();
  renderCalloutStage();
  scheduleCalloutExpiry();
 },Math.max(0,firstExpiry-Date.now())+20);
}
function unlockedCalloutAchievements(){
 try{
  if(!state.view||!storage)return [];
  const linked=loadOnlineBinding(storage,state.view);
  if(!linked?.pilotId)return [];
  const pilots=loadPilots(storage);
  const saved=loadAchievementStore(storage,pilots.registry);
  if(!['empty','restored'].includes(saved.status))return [];
  return pilotAchievements(saved.store,linked.pilotId).unlocked;
 }catch{return [];}
}
const visibleRack=()=>{
 const rack=current()?.rack||[];
 const byId=new Map(rack.map(t=>[t.id,t]));
 const ordered=state.rackOrder.filter(id=>byId.has(id)).map(id=>byId.get(id));
 const seen=new Set(ordered.map(t=>t.id));
 for(const tile of rack)if(!seen.has(tile.id))ordered.push(tile);
 return ordered;
};
const showNotice=(message,bad=false,tone='info')=>{
 if(bad)state.lastErrorAt=Date.now();
 state.notice=message;
 paintFeedback($('online-log'),message,bad?'error':tone);
};
const gateError=(text)=>{
 $('online-gate-error').textContent=text;
 $('online-gate-error').hidden=!text;
};
function savedRoomForEntry(){
 const invite=location.hash.slice(1).toUpperCase();
 return loadRoomSession(storage,isRoomCode(invite)?invite:null);
}
function updateEntryControls(){
 const saved=savedRoomForEntry(),rejoin=$('online-rejoin');
 rejoin.hidden=!saved;
 if(saved)rejoin.textContent='Rejoin room '+saved.code+' →';
 rejoin.disabled=state.entering;
 $('online-create-button').disabled=state.entering;
 $('online-join-button').disabled=state.entering;
}
const requestId=()=>crypto.randomUUID();
async function requestApi(path,{method='GET',body,auth=false}={}){
 const headers={'Accept':'application/json'};
 if(body!==undefined)headers['Content-Type']='application/json';
 if(auth){
   if(!state.token)throw new Error('Your private room key was lost. Rejoin the room.');
   headers.Authorization='Bearer '+state.token;
 }
 let response;
 try{
   response=await fetch(ONLINE_API+path,{
     method,headers,body:body===undefined?undefined:JSON.stringify(body),
     cache:'no-store',mode:'cors',signal:AbortSignal.timeout(12000)
   });
 }catch(err){
   throw new Error('Unable to reach the online room server. Check your connection or its Cloudflare deployment.');
 }
 let result;
 try{result=await response.json();}catch{throw new Error('The room server returned an unreadable response.');}
 if(!response.ok){
   const error=new Error(result.error||'Unable to complete the room request.');
   error.status=response.status;throw error;
 }
 return result;
}
const roomPath=()=>'/api/rooms/'+state.code;
function reconcileOnlineDraft(oldMatch,newMatch){
 if(!oldMatch||!newMatch)return 0;
 const owned=new Set((newMatch.rack||[]).map(t=>t.id));
 state.rackOrder=state.rackOrder.filter(id=>owned.has(id));
 if(oldMatch.turn!==newMatch.turn||oldMatch.current!==newMatch.current){
  state.pending={};state.order=[];state.selected=null;
  state.swapping=false;state.swapIds.clear();
  return 0;
 }
 let dropped=0;
 for(const [index,tile] of Object.entries(state.pending)){
  if(newMatch.board[Number(index)]!=null||(tile.value!=='='&&!owned.has(tile.id))){
   delete state.pending[index];dropped++;
  }
 }
 state.order=state.order.filter(index=>state.pending[index]);
 if(state.selected!=='equals'&&state.selected&&!owned.has(state.selected))state.selected=null;
 for(const id of state.swapIds)if(!owned.has(id))state.swapIds.delete(id);
 return dropped;
}
const saveRoomFromServer=(payload,{reset=false}={})=>{
 const old=state.view,view=payload.room||payload;
 if(!isRoomCode(view?.code))throw new Error('Invalid room response.');
 const fresh=reset||!old||old.code!==view.code;
 if(!fresh&&view.revision<old.revision)return;
 let lostDraft=0;
 if(fresh){
  state.pending={};state.order=[];state.rackOrder=[];state.swapIds.clear();
  state.selected=null;state.swapping=false;state.shownResults=false;
  state.lastCalloutId=view.match?.callouts?.at(-1)?.id||null;
  $('online-callout-stage').replaceChildren();
  $('online-callout-stage').dataset.messageId='';
 }else if(old.revision!==view.revision){
  lostDraft=reconcileOnlineDraft(old.match,view.match);
  if(view.phase!=='playing'){
   state.pending={};state.order=[];state.selected=null;
   state.swapping=false;state.swapIds.clear();
  }
 }
 state.view=view;state.code=view.code;state.lastRevision=view.revision;
 const newest=view.match?.callouts?.at(-1);
 if(!fresh&&newest?.id!==undefined&&newest.id!==state.lastCalloutId){
  state.lastCalloutId=newest.id;
  const sender=view.people?.[newest.by]?.name||'Pilot';
  const radio=CALLOUT_BY_ID[newest.calloutId];
  if(radio&&recentCallouts().some(x=>x.id===newest.id))
   $('online-callout-live').textContent=sender+' transmitted '+radio.label+'.';
 }
 scheduleCalloutExpiry();
 const gained=ingestOnlineEvidence(storage,view).awarded;
 if(gained.length){
  if(payload?.event?.type==='scored'||state.ceremony||view.phase==='finished')
   state.pendingOnlineAwards.push(...gained);
  else showAchievementToast(gained);
 }
 updateOnlineAwardLabel();
 if(view.you?.avatar)state.alienDraft=safePilotAlien(view.you.avatar,view.you.index);
 render({previousBoard:state.ceremony?old?.match?.board:null});
 if(lostDraft>0)showNotice('Shared tiles changed. Conflicting private draft tiles were returned to your rack.',false,'warning');
 if(view.phase==='finished'&&!state.shownResults&&!state.ceremony&&!state.busy){
  state.shownResults=true;queueMicrotask(showResults);
 }
};
const setConnection=mode=>{
 const previous=state.connection;
 state.connection=mode;
 const detail=connectionFeedback(mode);
 const badge=$('online-connection');
 badge.textContent=mode==='live'?'● LIVE':mode==='reconnecting'?'◌ RETRY':mode==='polling'?'● SYNC':'○ OFF';
 badge.className='online-connection'+(mode==='live'?' is-live':
   mode==='reconnecting'||mode==='polling'?' is-reconnecting':'');
 badge.dataset.tone=detail.tone;
 badge.title=detail.description;
 badge.setAttribute('aria-label',detail.label+'. '+detail.description);
 $('online-dot').style.background=mode==='live'?'#84ebc8':
   mode==='reconnecting'||mode==='polling'?'#ead28e':'#7c94a0';
 // Announce transitions, not every polling refresh. The existing log is the
 // accessible status region and is now visible on phones as well as desktop.
 // A failed equation needs to remain readable; connection state is always
 // available in its own badge even while this notice is temporarily retained.
 if(previous!==mode&&state.code&&Date.now()-state.lastErrorAt>=5000){
   if(mode==='reconnecting'||mode==='polling'){
     showNotice(detail.description,false,'warning');
   }else if(mode==='live'&&(previous==='reconnecting'||previous==='polling')){
     showNotice('Live signal restored. Check the current turn and board before submitting.',false,'success');
   }
 }
};
function disconnectSockets(){
 if(state.reconnectTimer){clearTimeout(state.reconnectTimer);state.reconnectTimer=null;}
 if(state.ws){
   const ws=state.ws;state.ws=null;
   ws.onclose=null;ws.onmessage=null;ws.onerror=null;
   try{ws.close();}catch{}
 }
}
function connectSocket(){
 if(!state.code||!state.token||document.hidden)return;
 disconnectSockets();
 let ws;
 try{
   ws=new WebSocket(ONLINE_API.replace(/^http/,'ws')+roomPath()+'/ws');
 }catch{setConnection('polling');return;}
 state.ws=ws;
 ws.onopen=()=>{
   if(state.ws!==ws)return;
   state.lastSocketSignal=Date.now();
   state.reconnectDelay=2500;
   setConnection('live');
 };
 ws.onmessage=event=>{
   if(state.ws!==ws)return;
   state.lastSocketSignal=Date.now();
   let msg;
   try{msg=JSON.parse(event.data);}catch{return;}
   if(msg.type==='expired'){
     clearSession();
     gateError('This room has expired. Create or join a new room.');
     return;
   }
   if(msg.type==='revision'&&msg.revision>state.lastRevision){
     state.wantedRevision=Math.max(state.wantedRevision,msg.revision);
     if(!state.busy&&!state.refreshing)void refreshRoom();
   }
 };
 ws.onerror=()=>{if(state.ws===ws)setConnection('reconnecting');};
 ws.onclose=()=>{
   if(state.ws!==ws)return;
   state.ws=null;setConnection('reconnecting');
   // Background tabs do not reconnect repeatedly while students are away.
   if(document.hidden)return;
   void refreshRoom();
   state.reconnectTimer=setTimeout(()=>{
     if(!state.code||!state.token||document.hidden)return;
     // The room sends its current revision on WebSocket connection. A state
     // fetch follows only when that revision has actually changed.
     connectSocket();
   },state.reconnectDelay);
   state.reconnectDelay=Math.min(60000,state.reconnectDelay*1.75);
 };
}
function clearSession(){
 forgetRoomSession(storage,state.code,state.token);
 disconnectSockets();state.view=null;state.code=null;state.token=null;
 if(state.calloutTimer)clearTimeout(state.calloutTimer);
 state.calloutTimer=null;state.lastCalloutId=null;state.lastErrorAt=0;
 $('online-callout-live').textContent='';
 state.pending={};state.order=[];state.rackOrder=[];state.swapIds.clear();
 state.selected=null;state.swapping=false;state.pendingRequest=null;
 state.busy=false;state.lastRevision=0;state.wantedRevision=0;state.ceremony=null;state.shownResults=false;
 state.pendingOnlineAwards=[];
 history.replaceState(null,'',location.pathname);
 setConnection('offline');
 render();gateError('');
}
async function refreshRoom(){
 if(!state.code||!state.token||state.refreshing||state.busy)return;
 const {code,token}=state;
 state.refreshing=true;
 let updated=false;
 try{
   const response=await requestApi(roomPath()+'/state',{auth:true});
   if(state.code!==code||state.token!==token)return;
   if(response.room.revision!==state.lastRevision)saveRoomFromServer(response);
   updated=true;
   if(state.connection!=='live')setConnection('polling');
 }catch(err){
   if(state.code!==code||state.token!==token)return;
   setConnection('reconnecting');
   if(err.status===401||err.status===404||err.status===410){
     clearSession();
     $('online-join-code').value=code;
     gateError('Your saved seat is unavailable. You can join again if the lobby is still open.');
   }else showNotice(err.message,true);
 }finally{
   state.refreshing=false;
   // Only issue another request if a newer revision arrived mid-fetch.
   if((updated||state.code!==code||state.token!==token)&&!state.busy&&state.wantedRevision>state.lastRevision)
     queueMicrotask(()=>void refreshRoom());
 }
}
function showEntry(){
 updateEntryControls();
 updateOnlineAwardLabel();
 if($('online-pilot-picker').parentElement!==$('online-avatar-entry-slot'))
  $('online-avatar-entry-slot').append($('online-pilot-picker'));
 renderPilotPicker();
 $('online-gate').hidden=false;
 $('online-entry').hidden=false;
 $('online-lobby').hidden=true;
 $('gate-title').textContent='Play together, from anywhere.';
 $('gate-description').textContent=
   'Create a room or enter a six-character code. Each pilot joins on their own device.';
}
function showLobby(){
 if(!state.view)return;
 if($('online-pilot-picker').parentElement!==$('online-avatar-lobby-slot'))
  $('online-avatar-lobby-slot').append($('online-pilot-picker'));
 renderPilotPicker();
 const v=state.view;
 const kit=TILE_SET_BY_ID[normalizeTileSet(v.tileSet)];
 $('online-lobby-kit').textContent='MATHEMATICAL KIT · '+kit.short.toUpperCase()+' — '+kit.title+' · '+kitRackSize(kit.id)+' tiles per rack'+
   ' · Game '+(v.gameSeconds?Math.round(v.gameSeconds/60)+' min':'unlimited');
 $('online-gate').hidden=false;
 $('online-entry').hidden=true;
 $('online-lobby').hidden=false;
 $('gate-title').textContent='Pilots assembling.';
 $('gate-description').textContent='Send the code or invite link to other pilots.';
 $('lobby-code').textContent=v.code;
 $('online-lobby-count').textContent=v.people.length+' / '+v.maxPlayers;
 const players=$('online-lobby-players');
 players.replaceChildren(...v.people.map((p,i)=>{
   const node=document.createElement('div');node.className='online-lobby-player';
   const avatar=document.createElement('span');avatar.className='local-score-avatar';
   paintPilotAvatar(avatar,p.avatar,i,{size:52,framing:'bust'});
   const name=document.createElement('strong');name.textContent=p.name;
   const badge=document.createElement('small');badge.textContent=p.host?'HOST':'PILOT';
   node.append(avatar,name,badge);return node;
 }));
 const host=v.you.host,ready=v.people.length>=2;
 $('online-start-match').hidden=!host;
 $('online-start-match').disabled=!host||!ready||state.busy;
 $('online-lobby-note').textContent=host?
   (ready?'Ready to start, or wait for more pilots.':'Another pilot must join before you can start.'):
   'Waiting for '+v.people[0].name+' to start the match.';
}
function renderCalloutStage(){
 const stage=$('online-callout-stage'),latest=recentCallouts().at(-1);
 if(stage.dataset.messageId===(latest?.id||''))return;
 stage.dataset.messageId=latest?.id||'';
 stage.replaceChildren();
 if(!latest)return;
 const sender=current().players[latest.by],item=CALLOUT_BY_ID[latest.calloutId];
 if(!sender||!item)return;
 const avatar=document.createElement('span');avatar.className='local-score-avatar';
 paintPilotAvatar(avatar,sender.avatar,latest.by,{size:39,framing:'portrait'});
 const words=document.createElement('span');words.className='online-radio-person';
 const name=document.createElement('strong');name.textContent=sender.name;
 const speech=document.createElement('span');speech.textContent=item.glyph;
 words.append(name,speech);stage.append(avatar,words);
}
function renderStandings(){
 const v=state.view,match=v?.match;
 const container=$('online-scores');container.replaceChildren();
 if(!match)return;
 const finalScores=new Map((match.standings||[]).map(p=>[p.index,p]));
 const top=Math.max(...match.players.map(p=>p.score));
 const recent=new Map(recentCallouts().map(x=>[x.by,x]));
 for(const p of match.players){
  const final=finalScores.get(p.index),scoreValue=final?.net??p.score;
  const leader=final?final.winner:p.score===top&&p.score>0;
  const line=recent.get(p.index),signal=CALLOUT_BY_ID[line?.calloutId];
  const row=document.createElement('div');
  row.className='local-score-row'+(p.index===match.current&&v.phase==='playing'?' is-active':'')+
   (leader?' is-leader':'')+
   (signal?' has-callout':'');
  row.dataset.playerIndex=String(p.index);
  const avatar=document.createElement('span');avatar.className='local-score-avatar';
  paintPilotAvatar(avatar,p.avatar,p.index,{size:38,framing:'portrait'});
  const name=document.createElement('span');name.className='local-score-name';name.textContent=p.name+
   (p.index===v.you.index?' · YOU':'');
  const score=document.createElement('span');score.className='local-score-points';
  const strong=document.createElement('strong');strong.textContent=scoreValue;
  const small=document.createElement('small');small.textContent=p.rackCount+' TILES';
  score.append(strong,small);row.append(avatar,name,score);
  if(signal){
   const bubble=document.createElement('span');
   bubble.className='online-speech-bubble';bubble.textContent=signal.glyph;
   bubble.title=p.name+' says '+signal.label;
   bubble.setAttribute('aria-hidden','true');
   row.append(bubble);
  }
  row.setAttribute('aria-label',p.name+': '+scoreValue+(final?' net points':' points'));
  container.append(row);
 }
}
function renderBoard(previousBoard){
 const board=$('board'),view=state.view,match=view?.match;
 const lockedBoard=match?.board||EMPTY_BOARD;
 const focus=board.contains(document.activeElement);
 const preview=inspectPlacement(lockedBoard,state.pending);
 const playing=myTurn(),nodes=[];
 for(let i=0;i<SIZE*SIZE;i++){
   const [r,c]=coords(i),locked=lockedBoard[i],pending=state.pending[i];
   // Preserve the scoring animation on existing tiles while new moves arrive.
   if(previousBoard&&Boolean(previousBoard[i])===Boolean(locked))continue;
   const tile=pending||locked,bonus=bonusAt(r,c);
   const node=document.createElement('button');node.type='button';
   node.className='cell'+(bonus?' bonus-'+bonus.toLowerCase():'')+
     (tile?' occupied':'')+(pending?' pending':'')+
     (state.selected&&playing&&!locked?' drop-ready':'')+
     (preview.indices?.includes(i)?' path-cell':'');
   node.dataset.index=String(i);node.dataset.locked=String(Boolean(locked));
   node.tabIndex=state.focusIndex===i?0:-1;
   node.setAttribute('role','gridcell');
   node.setAttribute('aria-label','Row '+(r+1)+', column '+(c+1)+': '+
     (tile?tile.value:(bonus||'empty'))+(pending?', unscored':''));
   if(tile){
     const glyph=document.createElement('span');glyph.className='board-tile'+
       (isBlank(tile)?' placed-wildcard':'')+(tileFaceClass(tile.value)?' '+tileFaceClass(tile.value):'');renderTileFace(glyph,tile.value);
     node.append(glyph);
   }else if(bonus){
     const glyph=document.createElement('span');glyph.className='bonus-label';
     glyph.textContent=bonus==='START'?'✳':bonus;node.append(glyph);
   }
   node.onclick=e=>{if(!wasDragClick(e))placeAt(i);};
   node.addEventListener('keydown',e=>{
     const keys={ArrowLeft:[0,-1],ArrowRight:[0,1],ArrowUp:[-1,0],ArrowDown:[1,0]};
     if(keys[e.key]){
       e.preventDefault();const [dr,dc]=keys[e.key];
       state.focusIndex=pos(Math.max(0,Math.min(SIZE-1,r+dr)),Math.max(0,Math.min(SIZE-1,c+dc)));
       $('#board').querySelector('[data-index="'+state.focusIndex+'"]')?.focus({preventScroll:true});
     }else if((e.key==='Delete'||e.key==='Backspace')&&state.pending[i]){
       e.preventDefault();removePending(i);
     }
   });
   if(pending&&playing)enableTileDrag(node,{kind:'pending',index:i},onTileDrop);
   if(previousBoard)board.children[i].replaceWith(node);
   else nodes.push(node);
 }
 if(!previousBoard)board.replaceChildren(...nodes);
 if(focus)board.querySelector('[data-index="'+state.focusIndex+'"]')?.focus({preventScroll:true});
}
function renderRack(){
 const v=state.view,match=v?.match;
 const all=visibleRack();
 const used=new Set(Object.values(state.pending).filter(t=>t.value!=='=').map(t=>t.id));
 const rack=all.filter(t=>!used.has(t.id)),enabled=canArrangeRack();
 const root=$('rack');root.replaceChildren();
 for(const [index,tile] of rack.entries()){
   const button=document.createElement('button');button.type='button';
   button.className='tile'+(state.selected===tile.id?' selected':'')+
     (state.swapIds.has(tile.id)?' marked':'')+
     (isBlank(tile)?' wildcard wildcard-'+tile.blank:'')+
      (tileFaceClass(tile.value)?' '+tileFaceClass(tile.value):'');
   button.dataset.tileId=tile.id;button.dataset.rackIndex=String(index);
   const face=document.createElement('span');renderTileFace(face,isBlank(tile)?
     BLANK_KINDS[tile.blank].symbol:tile.value);
   const p=document.createElement('sub');p.textContent=isBlank(tile)?
     (tile.blank==='blank-number'?'N':tile.blank==='blank-operator'?'OP':'ALL'):tile.points;
   button.append(face,p);
   button.disabled=!enabled;
   button.setAttribute('aria-label',isBlank(tile)?
     'Blank '+BLANK_KINDS[tile.blank].label+', zero points':'Tile '+tile.value+', '+tile.points+' points');
   button.setAttribute('aria-pressed',String(state.selected===tile.id||state.swapIds.has(tile.id)));
   button.onclick=e=>{
     if(wasDragClick(e)||!myTurn())return;
     if(state.swapping){
       if(tile.pairId){
         const pair=all.filter(t=>t.pairId===tile.pairId);
         const marked=pair.every(t=>state.swapIds.has(t.id));
         pair.forEach(t=>marked?state.swapIds.delete(t.id):state.swapIds.add(t.id));
       }else state.swapIds.has(tile.id)?state.swapIds.delete(tile.id):state.swapIds.add(tile.id);
     }else state.selected=state.selected===tile.id?null:tile.id;
     render();
   };
   if(enabled&&!state.swapping)enableTileDrag(button,{kind:'rack',id:tile.id},onTileDrop);
   root.append(button);
 }
 $('online-rack-count').textContent=rack.length+' / '+kitRackSize(v?.tileSet);
 $('online-shuffle').disabled=!enabled||state.swapping||rack.length<2;
 $('equals-tile').disabled=!myTurn()||state.swapping;
 $('equals-tile').classList.toggle('selected',state.selected==='equals');
 $('online-rack-label').textContent=match?'YOUR PRIVATE RACK · '+v.you.name.toUpperCase():'YOUR PRIVATE RACK';
}
function renderPreview(){
 const board=current()?.board||EMPTY_BOARD,preview=inspectPlacement(board,state.pending);
 const eligible=Boolean(freeExchangeReason(current()?.rack||[]))&&!current()?.freeExchangeUsed&&state.swapIds.size<=1;
 const can=myTurn();
 $('equation-preview').dataset.state=state.swapping?'swap':preview.status;
 $('equation-preview').classList.toggle('ceremony-active',Boolean(state.ceremony));
 $('ceremony-readout').hidden=!state.ceremony;
 $('online-expression').textContent=state.swapping?'TILE EXCHANGE':preview.text||'—';
 $('online-preview-status').textContent=state.swapping?
  (eligible?'Select one tile for a free swap; swapping several costs your turn.':'Choose tiles to replace; exchanging uses the turn.'):
  can?preview.feedback:state.view?.phase==='playing'?'Tiles can be placed on your turn.':
  state.view?.phase==='finished'?'This match is complete.':'Wait for the match to begin.';
 $('online-potential').textContent=preview.ready&&!state.swapping?
  '+'+scoreMove(board,state.pending,preview,{rackSize:kitRackSize(state.view?.tileSet)}).total:'—';
 $('online-score').disabled=!can||state.swapping||!Object.keys(state.pending).length;
 $('online-clear').disabled=!can||(!state.swapping&&!state.selected&&!Object.keys(state.pending).length);
 $('online-clear').textContent=state.swapping?'× CANCEL':'× CLEAR';
 $('online-clear').setAttribute('aria-label',state.swapping?'Cancel tile swap':'Clear all unscored placements');
 $('online-pass').disabled=!can;
 $('online-swap').disabled=!can||(current()?.bagCount||0)<1;
 $('online-swap').textContent=state.swapping?
  '⇄ CONFIRM ('+state.swapIds.size+')':eligible?'⇄ FREE SWAP':'⇄ SWAP';
 $('online-undo').disabled=!can||!state.order.length;
}
function render({previousBoard=state.ceremony?current()?.board:null}={}){
 const v=state.view,match=v?.match;
 if(!v){showEntry();}
 else if(v.phase==='lobby'){showLobby();}
 else {$('online-gate').hidden=true;gateError('');}
 $('app').dataset.bracketKit=String(hasBracketPair(v?.tileSet));
 $('app').dataset.tileSet=normalizeTileSet(v?.tileSet);
 $('online-active-kit').textContent='KIT · '+TILE_SET_BY_ID[normalizeTileSet(v?.tileSet)].short.toUpperCase();
 $('online-room-code').textContent=v?.code||'······';
 $('online-room-code').title=v?.code?'Room '+v.code:'';
 $('online-share').disabled=!v;
 $('online-end-match').hidden=v?.phase!=='playing'||!v.you.host;
 $('online-end-match').disabled=state.busy||Boolean(state.ceremony);
 $('online-standings-label').textContent=v?.phase==='finished'?'FINAL NET SCORES':'LIVE STANDINGS';
 $('online-title').textContent=v?
   v.phase==='lobby'?'WAITING · ROOM '+v.code:
   v.phase==='finished'?'SIGNAL CLASH · FINAL SCORES':
   'SIGNAL CLASH · ROOM '+v.code:'SIGNAL CLASH · ONLINE';
 $('online-game-clock').textContent=v?.phase==='finished'?'MATCH ENDED':match?.gameDeadline?formatTime(match.gameDeadline-Date.now()):
   v?.gameSeconds?Math.round(v.gameSeconds/60)+' min game':'NO GAME LIMIT';
 $('online-clock').textContent=v?.phase==='finished'?'—':match?.deadline?formatTime(match.deadline-Date.now()):
   v?.turnSeconds?v.turnSeconds+'s':'NO TIMER';
 $('online-current').replaceChildren();
 const currentText=document.createElement('span');
 currentText.textContent=v?.phase==='finished'?'Match finished. Check the final standings.':
   match?(ownsTurn()?'Your turn: build a correct BIDMAS equation.':
      match.players[match.current].name+' is playing. Your rack is ready for your next turn.'):'Waiting for pilots to join.';
 if(match&&v.phase==='playing'){
   const portrait=document.createElement('span');
   paintPilotAvatar(portrait,match.players[match.current].avatar,match.current,
     {size:35,framing:'portrait'});
   $('online-current').append(portrait);
 }
 $('online-current').append(currentText);
 $('online-bag-count').textContent=match?.bagCount??'—';
 $('online-bag').disabled=!match;
 $('app').dataset.onlineTurn=String(myTurn());
 $('online-rack-hint').textContent=match&&v.phase==='playing'?
  (ownsTurn()?'YOUR TURN':'WAITING FOR YOUR TURN'):'';
 $('online-callout-open').disabled=!match||v.phase!=='playing'||state.busy;
 $('online-callout-status').textContent=match&&v.phase==='playing'?
  (match.sentCalloutThisTurn?'Sent · ready next turn':'1 available this turn'):
  'One transmission per turn';
 const recent=match?.lastMoves||[];
 $('online-moves').replaceChildren(...recent.slice(-3).reverse().map(m=>{
   const row=document.createElement('div');row.className='history-row';
   const who=document.createElement('span');who.textContent=match.players[m.player]?.name||'Pilot';
   const what=document.createElement('strong');what.textContent=m.equation?m.equation+' · +'+m.points:
     (m.type==='timeout'?'TIME OUT':m.type.toUpperCase().replace('-',' '));
   row.append(who,what);return row;
 }));
 renderStandings();renderCalloutStage();renderBoard(previousBoard);renderRack();renderPreview();
}
function removePending(i){
 if(!myTurn()||!state.pending[i])return;
 const prior=state.pending[i];delete state.pending[i];
 state.order=state.order.filter(x=>x!==i);
 if(prior.value!=='=')state.selected=prior.id;
 render();
}
function placeAt(index){
 if(!myTurn()||state.swapping)return;
 if(state.pending[index])return removePending(index);
 if(current()?.board[index]||!state.selected)return;
 if(state.selected==='equals'){
   state.pending[index]={id:'free-equals-'+index,value:'=',points:0};
   state.order.push(index);state.selected=null;render();return;
 }
 const tile=visibleRack().find(t=>t.id===state.selected);
 if(!tile||Object.values(state.pending).some(t=>t.id===tile.id))return;
 if(isBlank(tile)){
   const turn=current().turn;
   showWildcard(tile,value=>{
     if(!myTurn()||current().turn!==turn||current().board[index]||state.pending[index]||
       !current().rack.some(t=>t.id===tile.id))return;
     state.pending[index]={...tile,value,points:0};state.order.push(index);
     state.selected=null;render();
   });
   return;
 }
 state.pending[index]=tile;state.order.push(index);state.selected=null;render();
}
function onTileDrop(payload,target){
 if(!canArrangeRack()||state.swapping)return;
 if(target.kind==='board'){
   if(!myTurn())return;
   if(payload.kind==='pending'){
     if(payload.index===target.index)return;
     if(current()?.board[target.index])return;
     const old=state.pending[payload.index];
     if(!old)return;
     const swapped=state.pending[target.index];
     if(swapped)state.pending[payload.index]=swapped;
     else delete state.pending[payload.index];
     state.pending[target.index]=old;
     state.order=state.order.map(i=>i===payload.index?target.index:
       i===target.index?payload.index:i);
     render();return;
   }
   if(payload.kind==='rack'){state.selected=payload.id;placeAt(target.index);}
 }else if(target.kind==='rack'){
   if(payload.kind==='pending')removePending(payload.index);
   else if(payload.kind==='rack'){
     const all=visibleRack(),hidden=Object.values(state.pending).filter(t=>t.value!=='=').map(t=>t.id);
     const rearranged=reorderRack(all,payload.id,target.index,hidden);
     state.rackOrder=rearranged.map(t=>t.id);render();
   }
 }
}
function showDialog(eyebrow,title,content,buttons=[{label:'CLOSE'}]){
 $('online-dialog-eyebrow').textContent=eyebrow;
 $('online-dialog-title').textContent=title;
 const body=$('online-dialog-body');
 body.replaceChildren();
 if(typeof content==='string')body.textContent=content;
 else if(content)body.append(content);
 const actions=$('online-dialog-actions');
 actions.replaceChildren(...buttons.map(x=>{
   const b=document.createElement('button');b.type='button';
   b.className=x.primary?'primary-command':'secondary-command';
   b.textContent=x.label;
   b.onclick=()=>{$('online-dialog').close();x.action?.();};return b;
 }));
 if(!$('online-dialog').open)$('online-dialog').showModal();
}
$('online-dialog-close').onclick=()=>$('online-dialog').close();
function showWildcard(tile,callback){
 const content=document.createElement('div');
 const note=document.createElement('p');note.textContent='Assign a value to your '+BLANK_KINDS[tile.blank].label.toLowerCase()+
   ' wildcard. Its physical tile is worth zero points.';
 const choices=document.createElement('div');choices.className='online-wild-grid';
 for(const value of BLANK_KINDS[tile.blank].choices){
   const button=document.createElement('button');button.type='button';button.textContent=value;
   button.onclick=()=>{$('online-dialog').close();callback(value);};
   choices.append(button);
 }
 content.append(note,choices);
 showDialog('WILDCARD PROGRAMMER','Choose a value',content,[{label:'CANCEL'}]);
}
function showBag(){
 const inventory=current()?.bagInventory;if(!inventory)return;
 const wrap=document.createElement('div');wrap.className='bag-overview';
 const count=document.createElement('div');count.className='bag-overview-total';
 const total=document.createElement('strong');total.textContent=inventory.total;
 const detail=document.createElement('div');
 detail.textContent='PHYSICAL TILES LEFT IN SHARED BAG';
 count.append(total,detail);wrap.append(count);
 const pools=document.createElement('p');pools.className='bag-pool-summary';
 pools.textContent='NUMBER BAG '+inventory.pools.numbers+' · OPERATOR BAG '+inventory.pools.operators+
    (inventory.pools.brackets!==undefined?' · BRACKET PIECES '+inventory.pools.brackets:'');
 wrap.append(pools);
 const groups=document.createElement('div');groups.className='bag-inventory-groups';
 for(const group of inventory.groups){
   const section=document.createElement('section');section.className='bag-inventory-group';
   const heading=document.createElement('div');heading.className='bag-inventory-heading';
   const title=document.createElement('strong');title.textContent=group.title;
   const remaining=document.createElement('span');remaining.textContent=group.total+' remaining';
   heading.append(title,remaining);section.append(heading);
   const tiles=document.createElement('div');tiles.className='bag-inventory-tiles bag-inventory-'+group.id;
   for(const tile of group.tiles){
     const item=document.createElement('div');item.className='bag-inventory-tile'+(!tile.count?' is-empty':'');
     const face=document.createElement('span');face.className='bag-inventory-face';
      renderTileFace(face,tile.symbol);
     const num=document.createElement('strong');num.className='bag-inventory-count';num.textContent='×'+tile.count;
     item.append(face,num);item.setAttribute('aria-label',tile.label+': '+tile.count+' remaining');
     tiles.append(item);
   }
   section.append(tiles);groups.append(section);
 }
 wrap.append(groups);
 const note=document.createElement('p');note.className='bag-inventory-note';
 note.textContent='Only physical tiles remaining in the bag are counted. Tiles in any player rack or already on the board are excluded. The equals sign is unlimited and free; future draw order is hidden.';
 wrap.append(note);
 showDialog('BAG SCAN','Remaining shared tiles',wrap);
}
function showResults(){
 const match=current();if(!match?.standings)return;
 state.shownResults=true;
 const content=document.createElement('div');
 const intro=document.createElement('p');
 intro.textContent=match.reason==='host-ended'?'The host ended the match.':
   match.reason==='time-limit'?'The match timer ended the game.':
   match.reason==='stalled'?
   'Two full circuits without scoring ended the match.':'A pilot went out after the bag emptied.';
 content.append(intro);
 const table=document.createElement('div');table.className='online-results';
 for(const p of match.standings){
   const row=document.createElement('div');
   row.className='online-result'+(p.winner?' is-winner':'');
   const rank=document.createElement('strong');rank.textContent=p.winner?'★':String(p.rank);
   const portrait=document.createElement('span');portrait.className='alien-result-avatar';
   paintPilotAvatar(portrait,state.view.people[p.index]?.avatar,p.index,{size:40,framing:'bust'});
   const name=document.createElement('strong');name.textContent=p.name;
   const gross=document.createElement('span');gross.textContent=p.gross+' pts';
   const net=document.createElement('span');net.textContent='−'+p.penalty+' = '+p.net;
   row.classList.add('alien-online-result');
   row.append(rank,portrait,name,gross,net);table.append(row);
 }
 content.append(table);
 const medals=state.pendingOnlineAwards.splice(0);
 if(medals.length){
  const award=document.createElement('div');
  award.innerHTML=achievementRevealMarkup(medals);
  content.append(award);
 }
 const note=document.createElement('p');
 note.textContent='The winner has the highest final score after subtracting leftover rack tile points. Tied top scores share first place.';
 content.append(note);
 showDialog('SIGNAL CLASH COMPLETE','Final standings',content,
   [{label:'VIEW BOARD',primary:true},{label:'NEW ROOM',action:()=>{
     clearSession();showEntry();
   }}]);
}
function showCalloutPicker(){
 if(state.view?.phase!=='playing'||!current())return;
 const sent=current().sentCalloutThisTurn,unlocked=unlockedCalloutAchievements();
 const wrap=document.createElement('div');
 const intro=document.createElement('p');intro.className='online-radio-intro';
 intro.textContent=sent?'You have transmitted this turn. Your next signal is available after the turn changes.':
   'Pick one symbol. Everyone will see your alien say it.';
 wrap.append(intro);
 for(const [heading,options] of [
  ['FREE TRANSMISSIONS',CALLOUTS.filter(item=>!item.unlock)],
  ['ACHIEVEMENT TRANSMISSIONS',CALLOUTS.filter(item=>item.unlock)]
 ]){
  const subtitle=document.createElement('div');subtitle.className='online-radio-subtitle';
  subtitle.textContent=heading;wrap.append(subtitle);
  const grid=document.createElement('div');grid.className='online-radio-grid';
  for(const item of options){
   const locked=!isCalloutUnlocked(item.id,unlocked);
   const button=document.createElement('button');button.type='button';
   button.className='online-radio-choice'+(locked?' is-locked':'');
   button.disabled=locked||sent||state.busy;
   button.title=locked?'Unlock '+getAchievement(item.unlock)?.title+' in the Achievement Hangar':item.label;
   button.setAttribute('aria-label',locked?item.label+' locked: '+getAchievement(item.unlock)?.title:item.label);
   const glyph=document.createElement('span');glyph.className='online-radio-glyph';glyph.textContent=item.glyph;
   const label=document.createElement('span');label.className='online-radio-name';label.textContent=item.label;
   button.append(glyph,label);
   if(item.unlock){
    const note=document.createElement('small');
    note.textContent=locked?'◇ '+getAchievement(item.unlock)?.title:'✦ UNLOCKED';
    button.append(note);
   }
   button.onclick=()=>{
    $('online-dialog').close();
    void mutate('callout',{calloutId:item.id}).then(result=>{
     if(result?.event?.type==='callout')showNotice('Alien transmission sent.',false,'success');
    });
   };
   grid.append(button);
  }
  wrap.append(grid);
 }
 const latest=(current()?.callouts||[]).slice(-3).reverse();
 if(latest.length){
  const subtitle=document.createElement('div');subtitle.className='online-radio-subtitle';
  subtitle.textContent='RECENT TRANSMISSIONS';wrap.append(subtitle);
  const log=document.createElement('p');log.className='online-radio-intro';
  log.textContent=latest.map(item=>(current().players[item.by]?.name||'Pilot')+
    ': '+(CALLOUT_BY_ID[item.calloutId]?.glyph||'')).join('  ·  ');
  wrap.append(log);
 }
 showDialog('ALIEN RADIO','Send a transmission',wrap);
}
$('online-callout-open').onclick=showCalloutPicker;
$('online-help').onclick=()=>{
 const wrap=document.createElement('div');
 wrap.className='training-steps';
 const rules=[
  ['Join on separate devices','The host creates a room; other pilots join with the code. The host chooses the kit and starts when at least two players have joined.'],
  ['Place a real equation','Tap or drag tiles onto a row or column. The first equation crosses the centre; later ones join locked tiles. The = sign is free; blanks can take a chosen value.'],
  ['Score, swap or pass','Press Score to check BIDMAS. Premium squares and connections boost points. Swap one tile free per turn when available, or pass if stuck.'],
  ['Wait, plan and transmit','While others play, rearrange your rack or try a private equation on the board. Send one Alien Radio symbol per turn; every pilot sees your alien speak.'],
   ['Win on net points','The match ends when the bag empties and a player clears their rack, or after two rounds without scoring. Unused rack tile points are deducted.']
 ];
 for(const [i,[title,body]] of rules.entries()){
   const row=document.createElement('div');row.className='training-step';
   const num=document.createElement('span');num.textContent=String(i+1).padStart(2,'0');
   const detail=document.createElement('div');const t=document.createElement('strong');t.textContent=title;
   const p=document.createElement('p');p.textContent=body;detail.append(t,p);row.append(num,detail);wrap.append(row);
 }
 if(hasBracketPair(state.view?.tileSet||$('online-tile-kit').value)){
  const note=document.createElement('p');note.className='training-footnote';
  note.textContent='Place or exchange both ( and ) together as a matched pair.';
  wrap.append(note);
 }
 showDialog('FLIGHT MANUAL','Online Signal Clash',wrap,[{label:!$('online-gate').hidden?(state.view?.phase==='lobby'?'BACK TO LOBBY':'BACK TO SETUP'):'BACK TO BOARD',primary:true}]);
};
$('online-gate-help').onclick=()=>$('online-help').click();
async function copyInvite(){
 if(!state.code){showNotice('Create or join a room first.',true);return;}
 const url=new URL('online.html#'+state.code,location.href).href;
 try{
   await navigator.clipboard.writeText(url);
   showNotice('Invite copied. Share the link with your other pilots.');
 }catch{
   showDialog('ROOM INVITE','Copy this room link',url,[{label:'CLOSE',primary:true}]);
 }
}
$('online-share').onclick=copyInvite;
$('lobby-copy').onclick=copyInvite;
$('online-bag').onclick=showBag;
$('equals-tile').onclick=()=>{if(!myTurn()||state.swapping)return;
 state.selected=state.selected==='equals'?null:'equals';render();};
$('online-undo').onclick=()=>{if(!myTurn()||!state.order.length)return;
 removePending(state.order.at(-1));};
$('online-shuffle').onclick=()=>{
 if(!canArrangeRack()||state.swapping)return;
 const placed=new Set(Object.values(state.pending).filter(tile=>tile.value!=='=').map(tile=>tile.id));
 const all=visibleRack();
 if(all.filter(tile=>!placed.has(tile.id)).length<2)return;
 state.rackOrder=shuffleAvailableRack(all,placed).map(tile=>tile.id);
 state.selected=null;
 render();
 showNotice('Your rack was shuffled privately. No turn used.');
};
$('online-clear').onclick=()=>{
 if(!myTurn())return;
 state.pending={};state.order=[];state.swapIds.clear();state.swapping=false;
 state.selected=null;render();
};
async function mutate(endpoint,payload){
 if(!state.view||state.busy)return;
 state.busy=true;render();
 const request={id:requestId(),revision:state.view.revision,...payload};
 state.pendingRequest={endpoint,request};
 try{
   const result=await requestApi(roomPath()+'/'+endpoint,{
     method:'POST',auth:true,body:request
   });
   state.pendingRequest=null;
   saveRoomFromServer(result);
   return result;
 }catch(err){
   showNotice(err.message,true);
   if([403,409,429].includes(err.status))state.pendingRequest=null;
   // Allow the conflict recovery request while the action spinner is active.
   state.busy=false;
   await refreshRoom();
   if(!err.status){
     showDialog('CONNECTION INTERRUPTED','Confirm your last action',
       'The server may have received your move. Reconnect and review the board before submitting another turn.',
       [{label:'BACK TO BOARD',primary:true},
        {label:'RETRY SAME ACTION',action:retryPending}]);
   }
   return null;
 }finally{
   state.busy=false;render();
   if(state.wantedRevision>state.lastRevision)void refreshRoom();
 }
}
async function retryPending(){
 const pending=state.pendingRequest;
 if(!pending||!state.code)return;
 state.busy=true;render();
 try{
   const response=await requestApi(roomPath()+'/'+pending.endpoint,{method:'POST',auth:true,body:pending.request});
   state.pendingRequest=null;saveRoomFromServer(response);
   if(response.event?.type==='scored')void playScoring(response.event);
 }catch(err){showNotice(err.message,true);state.busy=false;await refreshRoom();}
 finally{
   state.busy=false;render();
   if(state.wantedRevision>state.lastRevision)void refreshRoom();
 }
}
function clearCeremony(){
 const cells=$('board').querySelectorAll('.scoring-lift,.scoring-settled');
 cells.forEach(cell=>{cell.classList.remove('scoring-lift','scoring-settled');cell.style.removeProperty('--ceremony-speed');});
 $('board').querySelectorAll('.score-pip').forEach(p=>p.remove());
}
function ceremonyReadout(ctl,label){
 $('ceremony-readout').hidden=false;
 $('equation-preview').classList.add('ceremony-active');
 $('ceremony-count').textContent=(ctl.awarded>=0?'+':'')+ctl.awarded;
 $('ceremony-tile-count').textContent=ctl.tiles+' / '+ctl.tileCount+' TILES';
 $('ceremony-step').textContent=label;
 $('ceremony-meter-fill').style.width=Math.max(0,Math.min(100,
   100*ctl.awarded/Math.max(1,ctl.total)))+'%';
}
function endScoring(ctl){
 if(!ctl||state.ceremony!==ctl||ctl.finished)return;
 ctl.finished=true;state.ceremony=null;
 clearCeremony();$('ceremony-readout').hidden=true;
 $('equation-preview').classList.remove('ceremony-active');
 render();
 showNotice('Equation verified. +'+ctl.total+' points awarded.',false,'success');
 const content=document.createElement('div');
 const equation=document.createElement('p');equation.className='equation-result';
 equation.textContent=ctl.move.text;
 const breakdown=document.createElement('div');breakdown.className='score-breakdown';
 const lines=[
  ['Tile points',String(ctl.points.base)],
  ['Equation multiplier','×'+ctl.points.multiplier],
  ['Length bonus','+'+ctl.points.length],
  ['Correct calculation','+'+ctl.points.equation],
  ['Shared tile connection','+'+ctl.points.crossing],
  ['Played full rack','+'+ctl.points.sweep],
  ['TOTAL','+'+ctl.total]
 ];
 for(const [label,amount] of lines){
   const row=document.createElement('div');if(label==='TOTAL')row.className='total';
   const title=document.createElement('span');title.textContent=label;
   const val=document.createElement('b');val.textContent=amount;row.append(title,val);breakdown.append(row);
 }
 content.append(equation,breakdown);
 const medals=state.pendingOnlineAwards.splice(0);
 if(medals.length){
   const reveal=document.createElement('div');
   reveal.innerHTML=achievementRevealMarkup(medals);
   content.append(reveal);
 }
 showDialog('SERVER VERIFIED','+'+ctl.total+' points',content,[{label:'CONTINUE',primary:true,action:()=>{
   if(state.view?.phase==='finished')showResults();
 }}]);
}
async function playScoring(event){
 const points=event.points,move=event.move;
 if(!points||!move)return;
 const stages=buildScoringCeremony(points);
 const ctl={awarded:0,total:points.total,stages,move,points,
   tileCount:stages.filter(s=>s.kind==='tile').length,tiles:0,finished:false};
 state.ceremony=ctl;render();ceremonyReadout(ctl,'READY TO TRANSFER');
 if(document.hidden||matchMedia('(prefers-reduced-motion: reduce)').matches){
   endScoring(ctl);return;
 }
 const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 const active=()=>state.ceremony===ctl&&!ctl.finished;
 const speed=ceremonyDurationMs(ctl.tileCount);
 for(const stage of stages){
   if(!active())return;
   clearCeremony();
   if(stage.kind==='tile'){
     const cell=$('board').querySelector('[data-index="'+stage.index+'"]');
     if(cell){cell.style.setProperty('--ceremony-speed',speed+'ms');cell.classList.add('scoring-lift');}
     ceremonyReadout(ctl,'TILE '+(ctl.tiles+1));
     await pause(Math.round(speed*.7));
     if(!active())return;
     if(cell){
       cell.classList.add('scoring-settled');
       const pop=document.createElement('span');pop.className='score-pip';
       pop.textContent=stage.amount?'+'+stage.amount:'+0';
       pop.addEventListener('animationend',()=>pop.remove(),{once:true});
       cell.append(pop);
     }
     ctl.awarded+=stage.amount;ctl.tiles++;
     ceremonyReadout(ctl,stage.value+'  +'+stage.amount);
     await pause(Math.round(speed*.3));
   }else{
     ctl.awarded+=stage.amount;ceremonyReadout(ctl,stage.label);
     await pause(130);
   }
 }
 if(active())endScoring(ctl);
}
$('skip-ceremony').onclick=()=>endScoring(state.ceremony);
$('online-score').onclick=async()=>{
 if(!myTurn()||!Object.keys(state.pending).length)return;
 const check=inspectPlacement(current().board,state.pending);
 if(!check.ready){showNotice(check.feedback||'Finish the equation first.',true);return;}
 const placements=Object.entries(state.pending).map(([i,t])=>({
   index:Number(i),tileId:t.value==='='?'=':t.id,value:t.value
 }));
 const result=await mutate('action',{type:'score',placements});
 if(result?.event?.type==='scored')void playScoring(result.event);
};
$('online-pass').onclick=async()=>{
 if(!myTurn())return;
 if(Object.keys(state.pending).length){showNotice('Return your unscored tiles before passing.',true);return;}
 const result=await mutate('action',{type:'pass'});
 if(result){
   showNotice('Turn passed. Waiting for the next pilot.');
   if(state.view?.phase==='finished')showResults();
 }
};
$('online-swap').onclick=async()=>{
 if(!myTurn())return;
 if(!state.swapping){
   if(Object.keys(state.pending).length){showNotice('Clear unscored tiles before swapping.',true);return;}
   state.swapping=true;state.selected=null;render();
   showNotice('Select exactly one tile to swap free once per turn. Multiple tiles cost the turn.');
   return;
 }
 if(!state.swapIds.size){showNotice('Select at least one tile from your rack.',true);return;}
 const result=await mutate('action',{type:'exchange',ids:[...state.swapIds]});
 if(result){
   showNotice(result.event?.type==='free-exchange'?
     'Free tile swap complete. You may still score this turn.':'Tiles exchanged; the turn has passed.');
   if(state.view?.phase==='finished')showResults();
 }
};
$('online-start-match').onclick=async()=>{
 if(!state.view?.you.host||state.view.people.length<2)return;
 gateError('');
 const result=await mutate('start',{});
 if(result)showNotice('Match started! Build equations with BIDMAS.');
};
$('online-end-match').onclick=()=>{
 if(state.view?.phase!=='playing'||!me()?.host||state.busy||state.ceremony)return;
 showDialog('ROOM '+state.code,'End the match for everyone?',
  'This ends play immediately and shows the final standings after deducting unused rack points.',
  [{label:'KEEP PLAYING',primary:true},{label:'END FOR EVERYONE',action:async()=>{
   const result=await mutate('action',{type:'end-match'});
   if(result?.event?.type==='match-ended')showResults();
  }}]);
};
function openRoom(data,token,message,{newSeat=false}={}){
 state.token=token;
 saveRoomFromServer(data,{reset:true});
 if(newSeat){
  bindOnlineRoom(storage,state.view);
  const rewards=ingestOnlineEvidence(storage,state.view).awarded;
  if(rewards.length)showAchievementToast(rewards);
  updateOnlineAwardLabel();
 }
 saveRoomSession(storage,state.code,state.token);
 history.replaceState(null,'',location.pathname+'#'+state.code);
 connectSocket();
 showNotice(message,false,'success');
}
function setEntering(value){
 state.entering=value;
 updateEntryControls();
}
async function resumeRoom(session){
 if(!session||state.entering||state.view)return;
 setEntering(true);gateError('');
 state.code=session.code;state.token=session.token;
 try{
  const response=await requestApi(roomPath()+'/state',{auth:true});
  openRoom(response,session.token,'Rejoined room '+session.code+'.');
 }catch(err){
  if([401,404,410].includes(err.status)){
   clearSession();
   $('online-join-code').value=session.code;
   gateError('Your saved seat is unavailable. You can join again if the lobby is still open.');
  }else{
   state.code=null;state.token=null;
   gateError(err.message);
  }
 }finally{setEntering(false);}
}
$('online-rejoin').onclick=()=>void resumeRoom(savedRoomForEntry());
$('online-create-form').onsubmit=async e=>{
 e.preventDefault();
 if(state.entering)return;
 setEntering(true);gateError('');
 try{
   const data=await requestApi('/api/rooms',{method:'POST',body:{
     name:$('online-host-name').value,
     maxPlayers:Number($('online-player-limit').value),
     turnSeconds:Number($('online-timer-settings').value),
     gameSeconds:Number($('online-game-settings').value),
     tileSet:$('online-tile-kit').value,
     avatar:state.alienDraft
   }});
   if($('online-tile-kit').value!=='natural'&&data.room?.tileSet!==$('online-tile-kit').value){
     gateError('The online room server needs the updated maths-kit Worker deployment before it can host this tile set.');
     return;
   }
   openRoom(data,data.token,'Room created. Share the code and invite your pilots.',{newSeat:true});
 }catch(err){gateError(err.message);}
 finally{setEntering(false);}
};
$('online-join-form').onsubmit=async e=>{
 e.preventDefault();
 if(state.entering)return;
 gateError('');
 const code=$('online-join-code').value.trim().toUpperCase();
 if(!isRoomCode(code)){gateError('Enter the six characters from the host.');return;}
 const saved=loadRoomSession(storage,code);
 if(saved){await resumeRoom(saved);return;}
 setEntering(true);
 try{
   const data=await requestApi('/api/rooms/'+code+'/join',{
     method:'POST',body:{name:$('online-join-name').value,avatar:state.alienDraft}
   });
   openRoom(data,data.token,'Joined room '+code+'. Waiting for the host.',{newSeat:true});
 }catch(err){gateError(err.message);}
 finally{setEntering(false);}
};
async function leaveLobby(){
 if(!state.view||state.view.phase!=='lobby'||state.busy)return;
 state.busy=true;render();
 try{
   await requestApi(roomPath()+'/leave',{method:'POST',auth:true,
     body:{id:requestId(),revision:state.view.revision}});
   clearSession();
 }catch(err){
   gateError(err.message);
 }finally{state.busy=false;render();}
}
$('online-leave-lobby').onclick=()=>{
 if(state.busy)return;
 showDialog('ROOM '+state.code,'Give up your seat?',
  'Use Back to Mission Control to step away and keep your seat. Leaving the lobby frees your seat for another pilot.',
  [{label:'KEEP MY SEAT',primary:true},{label:'LEAVE LOBBY',action:leaveLobby}]);
};
function launchFromSetup(mode){
 let data;
 try{
  const raw=sessionStorage.getItem('equa-nova.pending-launch.v1');
  if(!raw)return false;
  sessionStorage.removeItem('equa-nova.pending-launch.v1');
  data=JSON.parse(raw);
 }catch{return false;}
 if(!data||data.version!==1||data.mode!==mode||
   !Array.isArray(data.names)||typeof data.names[0]!=='string'||data.names[0].length>20)return false;
 state.alienDraft=safePilotAlien(data.avatars?.[0],0);
 renderPilotPicker();
 if(data.mode==='host'){
  $('online-host-name').value=data.names[0];
  $('online-player-limit').value=String([2,3,4].includes(data.maxPlayers)?data.maxPlayers:2);
  $('online-timer-settings').value=String([0,60,90,120].includes(data.turnSeconds)?data.turnSeconds:0);
  $('online-game-settings').value=String([0,300,600,900,1200,1800].includes(data.gameSeconds)?data.gameSeconds:0);
  $('online-tile-kit').value=normalizeTileSet(data.tileSet);
  describeSelectedKit();
  $('online-create-form').requestSubmit();
 }else{
  $('online-join-name').value=data.names[0];
  $('online-join-code').value=typeof data.code==='string'?data.code:'';
  $('online-join-form').requestSubmit();
 }
 return true;
}
function restore(){
 const invite=location.hash.slice(1).toUpperCase();
 if(isRoomCode(invite))$('online-join-code').value=invite;
 else{
  const setup=new URLSearchParams(location.search).get('setup');
  if(['host','join'].includes(setup)&&launchFromSetup(setup))return;
 }
 void resumeRoom(savedRoomForEntry());
}
window.setInterval(()=>{
 if(state.view?.phase!=='playing')return;
 const match=current();
 if(match?.deadline)$('online-clock').textContent=formatTime(match.deadline-Date.now());
 if(match?.gameDeadline){
  $('online-game-clock').textContent=formatTime(match.gameDeadline-Date.now());
  $('online-game-clock').classList.toggle('local-time-urgent',match.gameDeadline-Date.now()<60000);
  if(Date.now()>=match.gameDeadline&&state.view.phase==='playing'&&!state.busy&&
    state.requestedExpiredDeadline!==match.gameDeadline){
   state.requestedExpiredDeadline=match.gameDeadline;
   void refreshRoom();
  }
 }
},250);
// The socket delivers revisions. Poll while disconnected and verify that an
// otherwise idle socket still responds, including after a network change.
window.setInterval(()=>{
 if(!state.view||document.hidden)return;
 if(state.connection!=='live'){void refreshRoom();return;}
 const idle=Date.now()-state.lastSocketSignal;
 if(idle>=15000){
  setConnection('reconnecting');
  state.ws?.close();
  void refreshRoom();
 }else if(idle>=10000&&state.ws?.readyState===WebSocket.OPEN){
  state.ws.send('ping');
 }
},5000);
function syncVisibleRoom(){
 if(document.hidden||!state.view)return;
 if(!state.ws&&!state.reconnectTimer)connectSocket();
 void refreshRoom();
}
document.addEventListener('visibilitychange',syncVisibleRoom);
window.addEventListener('online',syncVisibleRoom);
window.addEventListener('pageshow',event=>{if(event.persisted)syncVisibleRoom();});
window.addEventListener('keydown',event=>{
 if($('online-dialog').open||!$('online-gate').hidden||!myTurn())return;
 if(event.key==='='||event.key==='Enter'&&document.activeElement===$('equals-tile')){
   state.selected='equals';render();return;
 }
 if(event.key==='Escape'){state.selected=null;state.swapping=false;state.swapIds.clear();render();return;}
 if(event.key==='Backspace'&&state.order.length){
   event.preventDefault();removePending(state.order.at(-1));return;
 }
 const i=Number(event.key);
 if(i>=1&&i<=8&&String(i)===event.key){
   const used=new Set(Object.values(state.pending).map(t=>t.id));
   const tiles=visibleRack().filter(t=>!used.has(t.id));
   if(tiles[i-1]){state.selected=tiles[i-1].id;render();}
 }
});
initOnlineAlienPicker();
void loadPilotArtwork().then(()=>{
 renderPilotPicker();
 if(state.view)render();
});
render();
restore();

initBoardZoom();
