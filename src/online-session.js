const SESSION_KEY='equa-nova.online-room.v1';
const roomKey=code=>SESSION_KEY+':'+code;
export const isRoomCode=code=>typeof code==='string'&&/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/.test(code);

function readSession(storage,key){
 try{
  const session=JSON.parse(storage?.getItem(key)||'null');
  if(isRoomCode(session?.code)&&typeof session.token==='string'&&/^[A-Za-z0-9_-]{43}$/.test(session.token))
   return session;
 }catch{}
 return null;
}
export function loadRoomSession(storage,code=null){
 const recent=readSession(storage,SESSION_KEY);
 if(code===null||recent?.code===code)return recent;
 return isRoomCode(code)?readSession(storage,roomKey(code)):null;
}
export function saveRoomSession(storage,code,token){
 try{
  const previous=readSession(storage,SESSION_KEY);
  if(previous&&previous.code!==code)storage.setItem(roomKey(previous.code),JSON.stringify(previous));
  const session=JSON.stringify({code,token});
  storage?.setItem(roomKey(code),session);
  storage?.setItem(SESSION_KEY,session);
 }catch{}
}
export function forgetRoomSession(storage,code,token){
 try{
  if(readSession(storage,roomKey(code))?.token===token)storage.removeItem(roomKey(code));
  if(readSession(storage,SESSION_KEY)?.token===token)storage.removeItem(SESSION_KEY);
 }catch{}
}
