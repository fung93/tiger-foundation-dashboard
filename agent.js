import { installAnalyst } from '/agent-analyst.mjs?v=244';
import { installChat } from '/investor-chat.mjs?v=244';

const $ = id => document.getElementById(id);
const t = (en, zh) => document.documentElement.lang === 'zh-CN' ? zh : en;
const date = n => new Date(n).toLocaleString('en-GB', { timeZone:'Asia/Kuala_Lumpur',
  day:'2-digit', month:'short', hour:'2-digit', minute:'2-digit' }) + ' MYT';
const endpoint = '/api/agent-investor';
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('tiger-investor') : null;
let view = 'pending', watch = null, generation = 0, timer, busy = false, setup = null;
const analyst = installAnalyst({ request, authenticated: () => view === 'private', date });

const chat = installChat({ request, authenticated: () => view === 'private', date, analyst });

function reset(next) {
  ++generation;
  clearTimeout(timer);
  view = next;
  busy = false;
  watch = null;
  analyst.clear();
  chat.clear();
  $('investorKey').value = '';
  $('analystFocus').value = 'balanced';
  $('latest').replaceChildren();
  $('watchState').textContent = $('tracking').textContent = $('notice').textContent = '';
  render();
}

function render() {
  const signed = view === 'private';
  $('title').textContent = t('Investment agent', '投资助手');
  $('signOut').hidden = $('workspace').hidden = !signed;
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
      login:[t('Private access','私人登录'),t('Use your new investment access key. Keep your OpenAI key in Cloudflare.','请使用新的投资助手访问密钥。OpenAI 密钥仅存放在 Cloudflare。')],
      setup:[t('Finish setup','完成设置'),!setup?.storage?t('Check the private database binding.','请检查私人数据库绑定。'):
        !setup?.owner?t('Set INVESTOR_ACCESS_KEY on the private Worker.','请在私人 Worker 设置 INVESTOR_ACCESS_KEY。'):
        t('Check the dashboard address on the private Worker.','请检查私人 Worker 的网站地址。')],
      offline:[t('Connection unavailable','无法连接'),t('Check that both Cloudflare Workers have the latest deployment.','请检查两个 Cloudflare Worker 的部署版本。')],
      pending:[t('Connecting…','连接中…'),'']
    };
    [$('welcomeTitle').textContent,$('welcomeNote').textContent] = labels[view];
    return;
  }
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
    (reading.risk.gate==='debt' || reading.alerts?.length || reading.risk.concentration >= 50);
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

async function request(action, args = {}) {
  const epoch = generation;
  const response = await fetch(endpoint, { method:'POST', credentials:'same-origin', cache:'no-store',
    headers:{ 'content-type':'application/json' }, body:JSON.stringify({ action, ...args }), signal:AbortSignal.timeout(action==='ask'?70000:55000) });
  const data = await response.json().catch(() => null);
  if (epoch !== generation) throw Error('Closed');
  if (response.status === 401 && view === 'private') reset('login');
  if (!response.ok || !data) throw Error(data?.error || t('Connection unavailable.','无法连接。'));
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
    watch = response.watch;
    view = 'private';
    render();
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
channel?.addEventListener('message', e => { if (e.data === 'logout') reset('login'); });
window.addEventListener('tf-language-change', render);
window.addEventListener('pagehide', () => reset('pending'));
window.addEventListener('pageshow', e => { if (e.persisted) connect(); });
window.addEventListener('message', e => {
  if (e.origin === location.origin && e.source === window.parent && e.data?.type === 'tiger-agent-focus')
    (view === 'login' ? $('investorKey') : $('question')).focus();
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && window.parent !== window)
    window.parent.postMessage({ type:'tiger-agent-close' }, location.origin);
});
connect();
