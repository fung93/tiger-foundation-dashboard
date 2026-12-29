/* This panel only reads owner-authenticated POST responses. Keep no data
   on disk and invalidate late completions when the private view closes. */
export function installAnalyst({request,authenticated,date}){
  const $=id=>document.getElementById(id),root=$('agentAnalyst');
  const node=(tag,cls,text)=>{const el=document.createElement(tag);el.className=cls;el.textContent=text;return el;};
  const usd=n=>Number.isFinite(n)?n.toLocaleString('en-US',{style:'currency',currency:'USD'}):'—';
  const delta=n=>Number.isFinite(n)?(n>0?'+':'')+usd(n):'—';
  const num=n=>n.toLocaleString('en-US',{maximumSignificantDigits:6});
  const pct=n=>Number.isFinite(n)?n.toFixed(1)+'%':'—';
  let version=0,value=null,timer,pending=false;
  const render=()=>{
    clearTimeout(timer);
    if(!authenticated()||!value)return;
    const zh=window.TFI18n?.getLanguage()==='zh-CN'||document.documentElement.lang==='zh-CN';
    const t=(en,cn)=>zh?cn:en;
    const {latest:r,budget,configured,paused,enabled}=value;
    const fresh=r?.current&&r.validUntil>Date.now()&&!paused;
    const pick=r?.picks?.[r.index],ai=r?.ai?.status;
    const badge=$('analystState'),box=$('analystSummary');
    let report=$('analystReport');
    $('learningReport').replaceChildren();
    box.replaceChildren();report.replaceChildren();
    $('analystTitle').textContent=t('Investment analyst','投资分析');
    $('analystMore').textContent=t('Compare pools and ranges','比较资金池与区间');
    $('analystRun').textContent=pending?t('Reviewing…','分析中…'):t('Review now','立即分析');
    $('analystRun').disabled=pending||paused||!enabled;
    $('analystFocus').setAttribute('aria-label',t('Analysis focus','分析重点'));
    const choices=[t('Balanced','综合分析'),t('Risk first','风险优先'),t('LP income','LP 收益'),t('Past decisions','历史决策')];
    Array.from($('analystFocus').options).forEach((o,i)=>o.textContent=choices[i]);
    badge.textContent=!enabled?t('Off','已关闭'):paused?t('Paused','已暂停'):
      !configured?t('OpenAI key needed','待配置密钥'):ai==='reviewed'?t('OpenAI reviewed','OpenAI 已分析'):
      ai==='budget'?t('Budget reached','已达限额'):t('Calculated','计算结果');
    badge.dataset.state=ai==='reviewed'&&configured&&enabled&&!paused?'ready':'';
    $('analystBudget').textContent=t('OpenAI reserve this month · ','本月 OpenAI 预留 · ')+usd(budget.reservedUsd)+' / '+usd(budget.monthlyUsd)+
      t(' · conservative limit, actual billing may be lower',' · 预留上限，实际费用可能更低');
    const note=(el,s)=>el.append(node('p','agent-help',s));
    const heading=s=>report.append(node('h4','analyst-subtitle',s));
    const metric=(name,n)=>{const row=node('div','analyst-line','');row.append(node('span','',name),node('strong','',n));report.append(row);};
    if(!enabled||paused)note(box,t('Scheduled analysis is off.','自动分析已暂停。'));
    else if(!r)note(box,t('Review current lending risk and compare LP ranges across three chains.','查看当前借贷风险，比较三条链的 LP 区间。'));
    if(!configured)note(box,t('Add INVESTOR_OPENAI_KEY to the private Worker. Calculations work without it.','请在私有 Worker 配置 INVESTOR_OPENAI_KEY。基础计算仍可使用。'));
    if(!r)return;
    if(fresh)timer=setTimeout(render,Math.min(90001,r.validUntil-Date.now()+5));
    const risk=r.risk;
    const title=!fresh?t('Saved review · refresh before acting','已存分析 · 请先刷新'):risk.gate==='debt'?t('Review borrowing risk first','优先检查借贷风险'):
      risk.gate==='policy'?t('Your limits block a new LP suggestion','个人限制暂停新 LP 建议'):
      risk.gate==='incomplete'?t('Waiting for verified readings','等待读数验证')+' · '+risk.gaps.join(', '):
      pick?t('Paper study','模拟研究')+' · '+pick.chain.toUpperCase()+' · '+pick.pair:
      r.screened?t('Wait and reassess','等待下次评估'):t('No verified pool to compare','暂无可比较的已验证资金池');
    box.append(node('strong','analyst-lead',title));
    if(fresh&&risk.gate==='debt')note(box,t('LP ranges below are tracked on paper only. Review loan headroom before deploying capital.','下方仅模拟跟踪 LP 区间。请先检查借贷安全余量。'));
    if(risk.loans.length){
      const loan=risk.loans.reduce((a,b)=>a.health<b.health?a:b),weakest=loan.health;
      note(box,loan.market+' · '+t('Lowest loan health ','最低借贷健康度 ')+weakest.toFixed(2)+t(' → ',' → ')+(weakest*.85).toFixed(2)+
        t(' if collateral falls 15% against debt.','（抵押品相对债务下跌 15%）。'));
      note(box,'LTV '+pct(loan.ltvPct)+' / '+pct(loan.lltvPct)+t(' liquidation threshold · oracle buffer ',' 清算线 · 预言机缓冲 ')+pct(loan.bufferPct));
    }
    if(pick&&fresh&&risk.gate==='clear'){
      const numbers=node('div','analyst-figures','');
      for(const [k,v] of [[t('Price range','价格区间'),num(pick.lower)+' – '+num(pick.upper)],
        [t('Gross / day in range','区间内日毛收益'),usd(pick.daily)]]){
        const m=node('div','','');m.append(node('small','',k),node('b','',v));numbers.append(m);
      }
      box.append(numbers);
      note(box,t('Per $1,000 simulated. Before trading, gas and borrowing costs.','按模拟投入 $1,000 计算，未扣交易、网络与借款费用。'));
    }
    const caution={range:t('Income can stop outside the range.','超出区间可能停止收益。'),
      price:t('A price move can erase the income advantage.','价格波动可能抵消收益优势。'),
      competition:t('New liquidity can reduce your share.','新增流动性可能降低收益份额。'),
      costs:t('Check whether fees cover entry and reset costs.','请检查手续费收入能否覆盖建仓及调整成本。'),
      campaign:t('Rewards end with the campaign.','激励活动结束后奖励将停止。'),
      concentration:t('Much of your LP capital is in one pool.','LP 资金集中于单个池。')};
    if(fresh&&caution[r.ai.caution])note(box,caution[r.ai.caution]);
    if(['unavailable','invalid','key_rejected','limited'].includes(ai))note(box,t('OpenAI review unavailable. Showing calculations only.','OpenAI 暂不可用，仅显示计算结果。'));
    note(box,date(r.at)+' · '+t('Pools compared ','已比较的资金池 ')+r.screened+' · '+(r.sources.join(' / ')||'—'));
    heading(t('LP exposure','LP 风险敞口'));
    metric(t('Largest share of open LP principal','最大单池本金占比'),pct(risk.concentration));
    if(!risk.gaps.length)metric(t('Positions outside range','区间外仓位'),risk.outside);
    if(r.picks.length){
      heading(t('Equal $1,000 deposits · paper only','各模拟投入 $1,000'));
      note(report,t('Ranges tested at ±5%, ±10% and ±20%. Compare seven days of gross income with the worst principal difference from holding at ±15%. The screen ranks half the income plus that difference.','比较 ±5%、±10% 和 ±20% 区间。下列为七天毛收益，以及价格变动 ±15% 时相对持币最差的本金差额。按半数毛收益加本金差额排序。'));
      const focusLabel={risk:t('Smaller stress loss first','压力损失较小者优先'),income:t('Higher weekly income first','周收入较高者优先'),learning:t('More past closes first','历史平仓较多者优先')};
      if(focusLabel[r.focus])note(report,focusLabel[r.focus]);
      for(const p of r.picks){
        const label=p.chain.toUpperCase()+' · '+p.pair+' · '+num(p.fee/10000)+'%';
        metric((p===pick?t('Study · ','跟踪 · '):'')+label,num(p.lower)+' – '+num(p.upper));
        if(r.focus==='learning')note(report,t('Previous closes ','历史平仓 ')+p.prior);
        note(report,t('7 days ','7 天 ')+usd(p.week)+t(' · stress vs holding ',' · 压力情景与持币差额 ')+delta(p.downside)+
          (p.end?t(' · KAT ends ',' · KAT 结束 ')+date(p.end):'')+(p.widened?t(' · widened after prior misses',' · 根据历史结果扩大区间'):''));
      }
    }
    report=$('learningReport');
    const h=r.history,b=h.test;
    heading(t('LP Book · closed positions','LP 账本 · 已关闭仓位'));
    metric(t('Beat holding','优于持币'),h.beatHold+' / '+h.count);
    metric(t('Book result','账本损益'),delta(h.bookNetUsd));
    metric(t('Difference from holding','相对持币差额'),delta(h.edgeUsd));
    note(report,t('Historical totals exclude unverified costs.','历史汇总未扣未核实成本。')+
      (r.omitted?t(' Limited to 100 recent closes.',' 仅含最近 100 个平仓。'):''));
    if(b.count){
      metric(t('Paper rule vs actual LPs','模拟规则与实际 LP 差额'),delta(b.vsAlwaysLpUsd));
      note(report,t('After three prior closing dates in the same pool, LP only if prior results beat holding. Tested on ','同池有三个历史平仓日期后，仅在过去表现优于持币时选择 LP。测试仓位数 ')+b.count+
        t('. This rule is evaluated separately.','。该规则仅用于独立评估。'));
    }
    heading(t('Paper follow-ups','模拟跟踪'));
    metric(t('Open studies','跟踪中'),r.performance.active);
    note(report,t('Average principal vs holding, then with estimated income at the opening pace. Income needs 80% sample coverage. Costs excluded. These are hypothetical results.','依次为平均本金相对持币差额、按初始收益率加入模拟收入后的差额。覆盖率需达 80%，不含成本，均为模拟结果。'));
    for(const [name,series] of [['OpenAI',r.performance.reviewed],[t('Calculator','本地计算'),r.performance.results]]){
      if(!series||!Object.keys(series).length)continue;
      heading(name);
      for(const d of [1,7,14,30]){
        const line=series[d];
        metric(d+t('d',' 天')+' · '+(line?.count||0)+t(' measured',' 条记录')+
        (line?.missed?' · '+line.missed+t(' missed',' 条缺失'):''),line?.count?delta(line.edgeSum/line.count)+' / '+(line.modeled?delta(line.scenarioSum/line.modeled):'—'):'—');
      }
    }
    if(!Object.keys(r.performance.results).length&&!Object.keys(r.performance.reviewed||{}).length)
      note(report,t('Measurements are due after 1, 7, 14 and 30 days.','将在 1、7、14 和 30 天后跟踪。'));
    const recent=r.performance.recent.find(mark=>!mark.missed);
    if(recent){
      heading(t('Latest range comparison','最近区间比较')+' · '+recent.pair+' · '+recent.days+t('d',' 天')+(recent.reviewer==='openai'?' · OpenAI':''));
      for(const a of recent.alternatives)metric('±'+a.width+'% · '+pct(a.inside===null?null:a.inside*100)+t(' sampled in range',' 采样区间内'),delta(a.principal));
    }
  };
  async function load(manual=false){
    if(!authenticated()||pending)return;
    const ticket=++version;pending=true;
    $('analystRun').disabled=true;
    $('analystError').textContent='';
    if(manual)render();
    try{
      const {analyst}=await request(manual?'analystReview':'analystStatus',manual?{focus:$('analystFocus').value}:{});
      if(ticket===version&&authenticated())value=analyst;
    }catch(e){
      if(ticket===version&&authenticated())$('analystError').textContent=manual?e.message:'The private analyst service is unavailable.';
    }finally{if(ticket===version){pending=false;render();}}
  }
  $('analystRun').addEventListener('click',()=>load(true));
  window.addEventListener('tf-language-change',render);
  return {load,clear(){
    version++;pending=false;value=null;clearTimeout(timer);
    for(const id of ['analystSummary','analystState','analystReport','analystError','analystBudget','learningReport'])$(id).replaceChildren();
    root.querySelector('details').open=false;
    $('analystRun').disabled=true;
  }};
}
