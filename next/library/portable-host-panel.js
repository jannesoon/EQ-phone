// Device authority is never inferred from renderer/settings, API-key or V4's logged-in flag alone.
const BASE='https://jeeapoehmvwpsujsfhao.supabase.co';
const prefixes=['/functions/v1/yunshufang-web-api','/yunshufang-web-api'];
const PATH='/api/portable-host/v1/';
const codePattern=/^[0-9a-f]{32}$/;
const suffixPattern=/^[0-9a-f]{8}$/;
const proofPattern=/^[A-Za-z0-9_-]{43}$/;
const panels=new WeakMap();
const notices=Object.freeze({
  PORTABLE_BINDING_DENIED:'未通过书房登录或独立所有者确认，未授予或撤销权限。',
  PORTABLE_RPC_UNAVAILABLE:'当前未开放受保护的电脑授权。',
  PORTABLE_PAIR_EXPIRED:'此申请未领取且已过期，请回电脑重新登记。',
  PORTABLE_PAIR_WITHDRAWN:'书房已撤回这次申请，旧登记码不能重新批准。',
  PORTABLE_PAIR_REVOKED:'这次授权已撤销或已失效，旧登记码不能重新批准。',
  PORTABLE_PAIR_ALREADY_CLAIMED:'这次申请已领取，不需要再批准。可在设备列表核对授权。',
  PORTABLE_NOT_FOUND:'没有找到这个登记码，请核对后再试。',
  PORTABLE_PAIR_BUSY:'授权申请暂时受限，请稍后人工重试。'
});
function denied(code){const e=new Error('portable owner request unavailable');e.code=code;return e;}
function pairShape(r){return r?.ok===true&&codePattern.test(r.requestId)&&suffixPattern.test(r.hostSuffix)&&Number.isSafeInteger(r.expiresAt);}
function bindingShape(r){return r&&codePattern.test(r.bindingId)&&codePattern.test(r.sessionId)&&suffixPattern.test(r.hostSuffix)&&typeof r.active==='boolean'&&Number.isSafeInteger(r.expiresAt);}
function pendingShape(r){return r&&codePattern.test(r.requestId)&&suffixPattern.test(r.hostSuffix)&&Number.isSafeInteger(r.expiresAt);}
export function createPortableOwnerApi({requestJson,apiUrl,readSession,clock=()=>Date.now()}){
  const session=readSession();
  const live=()=>typeof session?.token==='string'&&session.token.length>0&&readSession()?.token===session.token;
  async function call(op,ownerProof,body,signal) {
    if(!live()||(op!=='inspect'&&!proofPattern.test(ownerProof)))throw denied('PORTABLE_BINDING_DENIED');
    const path=PATH+op;
    const endpoint=apiUrl(path);
    if(!prefixes.some(prefix=>endpoint===BASE+prefix+path))throw denied('PORTABLE_RPC_UNAVAILABLE');
    const payload=await requestJson(path,{method:'POST',headers:{'Content-Type':'application/json','X-Yunshufang-Write':'1'},
      session,signal,body:JSON.stringify(op==='inspect'?body:{ownerProof,...body})});
    if(!live())throw denied('PORTABLE_BINDING_DENIED');
    return payload;
  }
  return Object.freeze({
    live,
    async inspect(reviewCode,signal){
      if(!codePattern.test(reviewCode))throw denied('PORTABLE_NOT_FOUND');
      const r=await call('inspect',undefined,{reviewCode},signal);
      if(!pairShape(r)||r.expiresAt<=clock())throw denied('PORTABLE_PAIR_EXPIRED');
      if(!['awaiting-approval','awaiting-claim'].includes(r.state))throw denied('PORTABLE_RPC_UNAVAILABLE');
      return Object.freeze({reviewCode,requestId:r.requestId,hostSuffix:r.hostSuffix,expiresAt:r.expiresAt,state:r.state});
    },
    async approve(ownerProof,pair,signal){
      if(!pair||!codePattern.test(pair.reviewCode)||!codePattern.test(pair.requestId)||!suffixPattern.test(pair.hostSuffix)||
        !Number.isSafeInteger(pair.expiresAt)||pair.expiresAt<=clock())throw denied('PORTABLE_PAIR_EXPIRED');
      const r=await call('approve',ownerProof,{reviewCode:pair.reviewCode,requestId:pair.requestId},signal);
      if(!pairShape(r)||r.requestId!==pair.requestId||r.hostSuffix!==pair.hostSuffix||r.expiresAt!==pair.expiresAt||
         r.state!=='awaiting-claim'||typeof r.changed!=='boolean')throw denied('PORTABLE_BINDING_DENIED');
      return Object.freeze({state:r.state,changed:r.changed});
    },
    async list(ownerProof,signal){
      const r=await call('list',ownerProof,{},signal);
      if(r?.ok!==true||!Array.isArray(r.bindings)||r.bindings.length>40||!r.bindings.every(bindingShape)||
         !Array.isArray(r.pending)||r.pending.length>24||!r.pending.every(pendingShape))throw denied('PORTABLE_RPC_UNAVAILABLE');
      return [...r.pending.map(x=>Object.freeze({requestId:x.requestId,hostSuffix:x.hostSuffix,state:'awaiting-claim',active:false,
        expiresAt:x.expiresAt})),...r.bindings.map(x=>Object.freeze({bindingId:x.bindingId,sessionId:x.sessionId,hostSuffix:x.hostSuffix,
        active:x.active,expiresAt:x.expiresAt}))];
    },
    async revoke(ownerProof,binding,signal){
      if(!bindingShape(binding)||!binding.active)throw denied('PORTABLE_BINDING_DENIED');
      const r=await call('revoke',ownerProof,{bindingId:binding.bindingId,sessionId:binding.sessionId},signal);
      if(r?.ok!==true||r.revoked!==true)throw denied('PORTABLE_BINDING_DENIED');
      return true;
    },
    async withdraw(ownerProof,pending,signal){
      if(!pendingShape(pending)||pending.state!=='awaiting-claim')throw denied('PORTABLE_BINDING_DENIED');
      const r=await call('withdraw',ownerProof,{requestId:pending.requestId},signal);
      if(r?.ok!==true||r.revoked!==true||!['withdrawn','already-withdrawn','revoked-active','already-revoked'].includes(r.state))
        throw denied('PORTABLE_BINDING_DENIED');
      return r.state;
    },
  });
}
export function mountPortableHostOwnerPanel(root,transport){
  if(!root||panels.has(root))return;
  const api=createPortableOwnerApi(transport),doc=root.ownerDocument;
  function node(tag,text){const el=doc.createElement(tag);if(text)el.textContent=text;return el;}
  const title=node('h3','随身记忆仓 · 电脑发布授权');
  const expl=node('p','先只读核对电脑登记码，不用所有者确认码。确认尾号一致后再填写一次确认码并明确批准。领取后授权有效 30 天，到期可回电脑重新登记。');
  const ownerHelp=node('p','查看授权、撤回和撤销各自需要填写所有者确认码。输入只用于当次操作，不是书房密码，也不会发到电脑。');
  if(!api.live()){
    root.replaceChildren(title,node('p','登录书房后才可以核对、查看或撤销授权。'));
    return;
  }
  const proofLabel=node('label','独立所有者确认码');
  const proof=node('input');proof.type='password';proof.autocomplete='off';proof.maxLength=43;proof.spellcheck=false;proofLabel.append(proof);
  const pairLabel=node('label','电脑登记码');
  const pairInput=node('input');pairInput.type='text';pairInput.autocomplete='off';pairInput.maxLength=32;pairInput.spellcheck=false;pairLabel.append(pairInput);
  const status=node('p');status.setAttribute('role','status');
  const preview=node('p');const devices=node('ul');const actions=node('div');
  const controller=new AbortController();
  let selected=null,busy=false,closed=false,listed=[];
  const isLive=()=>!closed&&root.isConnected&&api.live();
  function button(label,fn,parent=actions){
    const el=node('button',label);el.type='button';el.className='secondary-button';el.addEventListener('click',fn);parent.append(el);return el;
  }
  const expires=x=>new Date(x).toLocaleString();
  function clearPreview(){selected=null;preview.textContent='';approve.disabled=true;}
  function renderList(){
    devices.replaceChildren();
    for(const binding of listed){
      const pending=binding.state==='awaiting-claim';
      const li=node('li','设备尾号 '+binding.hostSuffix+' · '+(pending?'已批准、待领取至 '+expires(binding.expiresAt):
        binding.active?'有效至 '+expires(binding.expiresAt):'已失效'));
      if(pending||binding.active)button(pending?'撤回待领取申请':'撤销这台电脑',()=>{
        if(!isLive()||busy||!doc.defaultView?.confirm(pending?'撤回尾号 '+binding.hostSuffix+' 的这次申请？若这一次刚被领取，也会撤销同一代授权。':
          '撤销尾号 '+binding.hostSuffix+' 这一次授权？'))return;
        return run(async(code,signal)=>{
          const action=pending?await api.withdraw(code,binding,signal):await api.revoke(code,binding,signal);
          if(isLive()){
            listed=pending?listed.filter(x=>x!==binding):listed.map(x=>x===binding?{...x,active:false}:x);
            renderList();
            status.textContent=action==='revoked-active'?'这次申请刚被领取，已撤销同一代授权。':
              action==='already-revoked'?'这次授权已失效。':action==='already-withdrawn'?'这次申请已撤回。':
              pending?'已撤回这次申请，电脑不能再领取。':'已撤销该次授权。';
          }
        });
      },li);
      devices.append(li);
    }
  }
  async function run(action,requireProof=true){
    if(!isLive()||busy)return;
    const code=requireProof?proof.value.trim():'';
    proof.value='';
    if(requireProof&&!proofPattern.test(code)){status.textContent='请填写本次操作的独立所有者确认码。';return;}
    busy=true;status.textContent='正在核对…';
    try{await action(code,controller.signal);}
    catch(e){if(isLive())status.textContent=notices[e?.payload?.code]||notices[e?.code]||'暂未完成，请重新核对。没有自动重试。';}
    finally{busy=false;}
  }
  button('只读核对登记',()=>{
    if(busy)return;
    clearPreview();
    const code=pairInput.value.trim().toLowerCase();
    return run(async(_owner,signal)=>{
      const found=await api.inspect(code,signal);
      if(!isLive()||pairInput.value.trim().toLowerCase()!==code)return;
      preview.textContent='设备尾号 '+found.hostSuffix+' · 登记有效至 '+expires(found.expiresAt)+'。请对照电脑原生弹窗。';
      if(found.state==='awaiting-claim'){
        status.textContent='这次申请已批准、尚未领取，无需再批准。';
      }else{
        selected=found;approve.disabled=false;
        status.textContent='尚未批准。尾号一致时请填写所有者确认码再批准。';
      }
    },false);
  });
  const approve=button('尾号一致，明确批准',()=>{
    if(!selected||busy||pairInput.value.trim().toLowerCase()!==selected.reviewCode)return;
    const current=selected;
    return run(async(owner,signal)=>{
      try{const decision=await api.approve(owner,current,signal);
        if(isLive()){clearPreview();pairInput.value='';status.textContent=decision.changed?
          '已批准这次申请。请回电脑选择“完成已批准登记”。':
          '这次申请此前已批准、尚未领取。无需再次批准。';}
      }catch(e){if(isLive())clearPreview();throw e;}
    });
  });
  approve.disabled=true;
  pairInput.addEventListener('input',()=>{clearPreview();if(!busy)status.textContent='';});
  button('查看电脑授权',()=>run(async(owner,signal)=>{
    if(isLive()){listed=[];renderList();}
    const results=await api.list(owner,signal);
    if(isLive()){listed=results;renderList();status.textContent=listed.length?'已读取电脑授权。':'尚无电脑授权。';}
  }));
  root.replaceChildren(title,expl,pairLabel,proofLabel,ownerHelp,actions,preview,status,devices);
  panels.set(root,{live:api.live,dispose(){closed=true;controller.abort();proof.value='';pairInput.value='';selected=null;listed=[];}});
}
export function keepPortableHostOwnerPanel(root){return panels.get(root)?.live()===true;}
export function disposePortableHostOwnerPanel(root){panels.get(root)?.dispose();panels.delete(root);}
