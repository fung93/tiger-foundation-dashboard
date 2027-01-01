import { installAnalyst } from '/agent-analyst.mjs?v=250';
import { installChat } from '/investor-chat.mjs?v=254';

const $ = id => document.getElementById(id);
const t = (en, zh) => document.documentElement.lang === 'zh-CN' ? zh : en;
const date = n => new Date(n).toLocaleString('en-GB', { timeZone:'Asia/Kuala_Lumpur',
  day:'2-digit', month:'short', hour:'2-digit', minute:'2-digit' }) + ' MYT';
const endpoint = '/api/agent-investor';
const local = ['127.0.0.1','localhost'].includes(globalThis.location?.hostname);
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('tiger-investor') : null;
let view = 'pending', watch = null, generation = 0, timer, busy = false, setup = null;
let openInbox=false, marking=false;
// Embedded views hide their own dashboard header.
if(document.documentElement.classList?.contains('agent-embedded'))$('agentTools').prepend($('bell'));
const analyst = installAnalyst({ request, authenticated: () => view === 'private', date, monitor: () =>
  watch?.controls.enabled && watch.reading?.revision===watch.controls.revision ? watch.reading : null });

const chat = installChat({ request, authenticated: () => view === 'private', date, analyst });

function reset(next) {
  ++generation;
  clearTimeout(timer);
  view = next;
  busy = false;
  watch = null;
  $('alerts').replaceChildren();
  $('inboxHelp').textContent=$('unread').textContent='';
  $('unread').hidden=true;
  marking=false;
  analyst.clear();
  chat.clear();
  $('investorKey').value = '';
  $('latest').replaceChildren();
  $('watchState').textContent = $('tracking').textContent = $('notice').textContent = '';
  render();
}

function render() {
  const signed = view === 'private';
  $('title').textContent = t('Investment agent', '投资助手');
  $('bell').hidden = $('signOut').hidden = $('workspace').hidden = !signed;
  $('welcome').hidden = signed;
  $('signOut').textContent = t('Sign out', '退出登录');
  $('retry').hidden = !['setup','offline'].includes(view);
  $('retry').textContent = t('Check again', '重新检查');
  $('login').hidden = view !== 'login';
  $('keyTitle').textContent = t('Investment access key','投资助手访问密钥');
  $('signIn').textContent = t('Sign in', '登录');
  $('signIn').disabled = $('refresh').disabled = $('tracking').disabled = busy;
  if (!signed) {
    const labels = {
      login:[t('Private access','私人登录'),local?t('Use your local access key. Never paste an OpenAI key here.','请使用本机访问密钥。请勿在此输入 OpenAI 密钥。'):t('Use your new investment access key. Keep your OpenAI key in Cloudflare.','请使用新的投资助手访问密钥。OpenAI 密钥仅存放在 Cloudflare。')],
      setup:[t('Finish setup','完成设置'),local?t('Set TIGER_LOCAL_ACCESS_KEY on this computer and restart the dashboard. Cloud chats stay private.','在本机设置 TIGER_LOCAL_ACCESS_KEY 后重新启动仪表板。云端聊天记录会保持私密。'):!setup?.storage?t('Check the private database binding.','请检查私人数据库绑定。'):
        !setup?.owner?t('Set INVESTOR_ACCESS_KEY on the private Worker.','请在私人 Worker 设置 INVESTOR_ACCESS_KEY。'):
        t('Check the dashboard address on the private Worker.','请检查私人 Worker 的网站地址。')],
      offline:[t('Connection unavailable','无法连接'),local?t('Restart the local dashboard.','请重新启动本机仪表板。'):t('Check that both Cloudflare Workers have the latest deployment.','请检查两个 Cloudflare Worker 的部署版本。')],
      pending:[t('Connecting…','连接中…'),'']
    };
    [$('welcomeTitle').textContent,$('welcomeNote').textContent] = labels[view];
    return;
  }
  renderInbox();
  const { controls, reading, monitor } = watch;
  const on = controls.enabled;
  $('workspace').dataset.inactive = String(!on);
  $('watchTitle').textContent = t('Risk monitor', '风险监测');
  $('scope').textContent = t('Read-only. The agent cannot trade or move funds.','只读。助手无法交易或转移资产。');
  $('tracking').classList.toggle('agent-primary', !on);
  $('tracking').textContent = on ? t('Pause monitoring','暂停监测') : t('Start monitoring','开始监测');
  $('refresh').textContent = t('Refresh', '刷新');
  $('watchState').textContent = !on ? t('Paused','已暂停') : !monitor ? t('Check workflow','请检查工作流') :
    !reading || reading.revision !== controls.revision ? t('Starting','启动中') :
    Date.now() - reading.at > 600000 ? t('Delayed','延迟') : t('Running','运行中');
  const warning = on && reading?.revision === controls.revision && Date.now()-reading.at <= 600000 &&
    (reading.risk.gaps.length || reading.risk.gate==='debt' || reading.alerts?.length || reading.risk.concentration >= 50);
  $('tabRisk').classList.toggle('attention', !!warning);
  $('schedule').textContent = t('Checks risk every 5 minutes and reviews LP ideas about every 4 hours. Starting enables OpenAI usage when connected, with a $10 monthly app allowance.',
    '每 5 分钟检查风险，约每 4 小时评估 LP。启动后如已连接 OpenAI 将使用 API 额度，每月应用预留上限 10 美元。');
  $('latest').replaceChildren();
  const line = text => {
    const p = document.createElement('p'); p.className = 'agent-help'; p.textContent = text; $('latest').append(p);
  };
  if (reading && reading.revision === controls.revision && on) {
    const risk = reading.risk;
    line(t('Last check · ','上次检查 · ') + date(reading.at));
    if (risk.gaps.length) line(t('Missing readings · ','缺失数据 · ') + risk.gaps.join(', '));
    if (risk.loans.some(l => l.breach || l.stressBreach)) line(t('Review borrowing risk first.','请优先检查借贷风险。'));
    for (const loan of risk.loans) line(loan.market + t(' · Health ',' · 健康度 ') + loan.health.toFixed(3) +
      ' · LTV ' + loan.ltvPct.toFixed(2) + '%');
    if (!risk.gaps.length) {
      line(t('LPs outside range · ','区间外 LP · ') + risk.outside);
      if (Number.isFinite(risk.concentration)) line(t('Largest pool · ','最大资金池 · ') + risk.concentration.toFixed(1) + t('% of LP principal','% 的 LP 本金'));
      for (const a of reading.alerts || []) {
        const text = a.kind === 'near' ? t('Within about 1% of a range boundary','距区间边界约 1% 以内') :
          a.kind === 'outside' ? t('Outside range','区间外') :
          'APR ' + a.before.toFixed(1) + '% → ' + a.after.toFixed(1) + '% · ' + date(a.at);
        line(a.name + ' · ' + text);
      }
    }
  }
}

function alertLabel(item){
  const label={
    loan:t('Loan limit crossed','借贷已超过限制'),stress:t('Loan limit at risk after a 15% drop','下跌 15% 可能超过借贷限制'),
    pool:t('High LP concentration','LP 集中度过高'),near:t('Within 1% of a range edge','距区间边界约 1%'),
    outside:t('Outside LP range','已超出 LP 区间'),decline:t('APR fell at least 20%','年化收益率下降至少 20%'),
    missing:t('Readings unavailable','部分数据不可用')
  };
  if(item.kind==='ended')return item.previous==='missing'?t('Readings restored','数据已恢复'):
    t('Alert ended · ','警报已解除 · ')+label[item.previous];
  return label[item.kind]||t('Risk update','风险更新');
}
function renderInbox(){
  const {items=[],unread=0,read=0}=watch.inbox||{};
  const title=t('Notifications','通知中心');
  $('inboxTitle').textContent=title;
  $('unread').hidden=!unread;
  $('unread').textContent=unread?String(unread):'';
  $('bell').setAttribute('aria-label',title+' · '+unread+t(' unread',' 条未读'));
  $('markRead').textContent=t('Mark all as read','全部标为已读');
  $('markRead').disabled=marking;
  $('markRead').hidden=!unread;
  $('viewRisk').textContent=t('View current risk','查看当前风险');
  const current=watch.controls.enabled&&watch.reading?.revision===watch.controls.revision;
  const status=!watch.controls.enabled?t('Monitoring paused.','监测已暂停。'):
    !current?t('Waiting for first check.','等待首次检查。'):
    Date.now()-watch.reading.at>600000?t('Checks delayed.','监测延迟。'):
    t('Last check · ','上次检查 · ')+date(watch.reading.at);
  $('inboxHelp').textContent=status+' '+t('The latest 60 alerts stay here. No phone push.','保留最近 60 条站内通知，不发送手机推送。');
  const list=$('alerts');
  list.replaceChildren();
  const line=(parent,tag,text)=>{const el=document.createElement(tag);el.textContent=text;parent.append(el);};
  if(!items.length)line(list,'p',t('No notifications yet.','暂无通知。'));
  for(const item of items){
    const block=document.createElement('article');
    block.dataset.unread=String(item.id>read);
    block.dataset.kind=item.kind;
    line(block,'strong',alertLabel(item));
    const details=[item.name];
    if(Number.isFinite(item.health))details.push(t('Health ','健康度 ')+item.health.toFixed(2)+' → '+item.stressed.toFixed(2)+t(' under stress','（压力测试）'));
    if(Number.isFinite(item.share))details.push(item.share.toFixed(1)+t('% of principal in one pool','% 本金集中于单个池'));
    if(item.kind==='decline')details.push(item.before.toFixed(1)+'% → '+item.after.toFixed(1)+'%');
    if(details.some(Boolean))line(block,'p',details.filter(Boolean).join(' · '));
    line(block,'small',(item.id>read?t('Unread · ','未读 · '):'')+date(item.at));
    list.append(block);
  }
}
function announceInbox(){
  const inbox=watch?.inbox;
  if(inbox)channel?.postMessage({unread:inbox.unread,through:inbox.read});
}
function applyRead(through){
  const inbox=watch?.inbox;
  if(!inbox||!Number.isSafeInteger(through)||through<=inbox.read)return;
  inbox.read=through;
  inbox.unread=inbox.items.filter(row=>row.id>through).length;
}
function acknowledgeVisible(){
  const through=watch?.inbox?.items[0]?.id,ticket=generation;
  if(!through||!watch.inbox.unread||marking||$('notifications').hidden)return;
  // A closed drawer still has a live document. Only acknowledge a visible
  // inbox after its contents have rendered, through the captured item id.
  requestAnimationFrame(()=>{
    if(ticket!==generation||view!=='private'||document.hidden||$('notifications').hidden||
      window.frameElement?.closest('dialog')?.open===false||$('alerts').scrollTop>0)return;
    if(through>watch.inbox.read)markRead(through);
  });
}
function showNotifications(){
  chat.show('Notifications');
  $('alerts').scrollTop=0;
  acknowledgeVisible();
}
$('bell').onclick=()=>$('notifications').hidden?showNotifications():chat.show('Chat');
$('viewRisk').onclick=()=>chat.show('Risk');
$('markRead').onclick=()=>markRead(watch?.inbox?.items[0]?.id);
document.addEventListener('visibilitychange',acknowledgeVisible);
$('alerts').addEventListener('scroll',acknowledgeVisible);
async function markRead(through){
  if(!through||marking||view!=='private')return;
  const ticket=generation;
  marking=true;
  $('markRead').disabled=true;
  try{
    const {inbox}=await request('markRead',{through});
    if(ticket!==generation)return;
    const read=Math.max(inbox.read,watch.inbox.read);
    if(inbox.items[0]?.id>=watch.inbox.items[0]?.id)watch.inbox=inbox;
    applyRead(read);
    announceInbox();
    $('notice').textContent='';
  }catch(e){if(ticket===generation)$('notice').textContent=e.message;}
  finally{if(ticket===generation){marking=false;renderInbox();}}
}

async function request(action, args = {}) {
  const epoch = generation;
  const response = await fetch(endpoint, { method:'POST', credentials:'same-origin', cache:'no-store',
    headers:{ 'content-type':'application/json' }, body:JSON.stringify({ action, ...args }),
    signal:AbortSignal.timeout(action==='ask'?70000:action==='analystStatus'?(args.inspect?33000:10000):55000) });
  const data = await response.json().catch(() => null);
  if (epoch !== generation) throw Error('Closed');
  if (response.status === 401 && view === 'private') reset('login');
  if (!response.ok || !data) throw Object.assign(Error(data?.error || t('Connection unavailable.','无法连接。')),{status:response.status});
  return data;
}

async function update(action = 'status', args = {}) {
  if (busy) return;
  const ticket = generation;
  busy = true;
  clearTimeout(timer);
  $('notice').textContent = '';
  render();
  try {
    if (action === 'login') {
      await request('login', args);
      action = 'status'; args = {};
    }
    const response = await request(action, args);
    if (ticket !== generation) return;
    if (!response.authenticated) return reset('login');
    const through=watch?.inbox?.read||0;
    watch = response.watch;
    applyRead(through);
    view = 'private';
    announceInbox();
    render();
    if(openInbox){showNotifications();openInbox=false;}
    else acknowledgeVisible();
    if (action === 'tracking') analyst.clear();
    await Promise.all([analyst.load(),chat.load()]);
  } catch (e) {
    if (generation === ticket) $('notice').textContent = e.message;
  } finally {
    if (generation === ticket) {
      busy = false;
      if (view === 'pending') view = 'offline';
      render();
      if (view === 'private') timer = setTimeout(() => update(), 60000);
    }
  }
}

async function connect() {
  reset('pending');
  const ticket = generation;
  try {
    const response = await fetch(endpoint + '?action=status', { credentials:'omit', cache:'no-store', signal:AbortSignal.timeout(12000) });
    const result = await response.json();
    if (ticket !== generation) return;
    if (!response.ok) return reset('offline');
    setup = result.readiness;
    if (!result.configured) return reset('setup');
    await update();
  } catch { if (ticket === generation) reset('offline'); }
}

$('login').addEventListener('submit', e => {
  e.preventDefault();
  const accessKey = $('investorKey').value;
  $('investorKey').value = '';
  update('login', { accessKey });
});
$('signOut').onclick = async () => {
  reset('pending');
  channel?.postMessage('logout');
  try { await request('logout'); reset('login'); }
  catch { reset('offline'); $('notice').textContent = t('Sign-out unconfirmed. Close the browser or clear site cookies.','退出未确认，请关闭浏览器或清除网站 Cookie。'); }
};
$('retry').onclick = connect;
$('refresh').onclick = () => update();
$('tracking').onclick = () => update('tracking', { revision:watch.controls.revision, enabled:!watch.controls.enabled });
channel?.addEventListener('message', e => {
  if(e.data==='logout')reset('login');
  else if(view==='private'&&e.data?.through>watch.inbox?.read){
    applyRead(e.data.through);
    renderInbox();
  }
});
window.addEventListener('tf-language-change', render);
window.addEventListener('pagehide', () => reset('pending'));
window.addEventListener('pageshow', e => { if (e.persisted) connect(); });
window.addEventListener('message', e => {
  if (e.origin !== location.origin || e.source !== window.parent || e.data?.type !== 'tiger-agent-focus') return;
  openInbox=e.data.inbox===true;
  if(view==='private'){
    if(openInbox)showNotifications();else chat.show('Chat');
    (openInbox?$('bell'):$('question')).focus();
    openInbox=false;
    update();
  }else if(view==='login')$('investorKey').focus();
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && window.parent !== window)
    window.parent.postMessage({ type:'tiger-agent-close' }, location.origin);
});
connect();
