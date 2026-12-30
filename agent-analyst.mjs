/* This panel only reads owner-authenticated POST responses. Keep no data
   on disk and invalidate late completions when the private view closes. */
export function installAnalyst({request,authenticated,date,monitor=()=>null}){
  const $=id=>document.getElementById(id),root=$('agentAnalyst');
  const node=(tag,cls,text)=>{const el=document.createElement(tag);el.className=cls;el.textContent=text;return el;};
  const usd=n=>Number.isFinite(n)?n.toLocaleString('en-US',{style:'currency',currency:'USD'}):'—';
  const delta=n=>Number.isFinite(n)?(n>0?'+':'')+usd(n):'—';
  const num=n=>n.toLocaleString('en-US',{maximumSignificantDigits:6});
  let version=0,value=null,timer,checkedAt=0,inspectPending=false,pending=false,running=false,lastRun=null,issue=null,waiting=false;
  const render=()=>{
    clearTimeout(timer);
    if(!authenticated())return;
    const zh=window.TFI18n?.getLanguage()==='zh-CN'||document.documentElement.lang==='zh-CN';
    const t=(en,cn)=>zh?cn:en;
    const errors={
      limit:t('Two checks were requested within a minute. Try again in one minute.','一分钟内已请求两次分析，请一分钟后重试。'),
      daily:t('The daily review limit has been reached. Scheduled checks continue.','今日手动分析已达上限，定时监测仍会继续。'),
      busy:t('Another review is still running. Its result will appear here when ready.','另一次分析仍在进行，完成后将在这里显示。'),
      changed:t('Monitoring settings changed. Check Risk before reviewing again.','监测设置已更改，请先查看风险页。'),
      unchanged:t('No new review was returned. Try again shortly.','未收到新的分析结果，请稍后重试。'),
      connection:t('The new review could not be confirmed. Check your connection and try again shortly.','暂时无法确认新分析结果，请检查网络后再试。'),
      status:t('Could not refresh the saved review.','暂时无法刷新已保存的分析。')
    };
    $('analystError').textContent=issue?errors[issue]:'';
    if(!value)return;
    const {latest:r,budget,configured,paused,enabled}=value;
    const fresh=r?.current&&r.validUntil>Date.now()&&!paused;
    const pick=r?.picks?.[r.index],ai=r?.ai?.status;
    const badge=$('analystState'),box=$('analystSummary');
    const report=$('analystReport');
    box.replaceChildren();report.replaceChildren();
    $('analystTitle').textContent=t('Portfolio review','投资组合回顾');
    $('analystHint').textContent=t('Positions refresh automatically. Review now compares fresh pool prices.',
      '持仓会自动更新。选择立即分析以比较最新池价。');
    $('analystMore').textContent=t('Why this result?','为什么得到这个结果？');
    $('analystRun').textContent=running?t('Reviewing…','分析中…'):t('Review now','立即分析');
    $('analystRun').disabled=running||paused||!enabled;
    $('analystBudget').textContent=t('Monthly OpenAI reserve · ','每月 OpenAI 预留 · ')+usd(budget.reservedUsd)+' / '+usd(budget.monthlyUsd);
    const note=(el,s)=>el.append(node('p','agent-help',s));
    const title=s=>box.append(node('strong','analyst-lead',s));
    const stamp=s=>box.append(node('span','review-date',s));
    const metric=(name,n)=>{
      const row=node('div','analyst-line','');
      row.append(node('span','',name),node('strong','',n));report.append(row);
    };
    const exposure=(el,risk)=>{
      const lp=risk?.lpSummary;
      if(lp)note(el,t('Open LPs · ','未平仓 LP · ')+lp.open+t(' · principal ',' · 本金 ')+usd(lp.principalUsd)+
        (lp.open&&Number.isInteger(lp.outside)?t(' · outside range ',' · 区间外 ')+lp.outside:''));
    };
    badge.dataset.state='';
    if(running){
      badge.textContent=t('Checking…','核实中…');
      note(box,waiting?t('Checking for a completed review…','正在获取已完成的分析…'):
        t('Checking your loans, positions and pool prices…','正在检查借贷、仓位和资金池报价…'));
      return;
    }
    if(!enabled||paused){
      badge.textContent=paused?t('Paused','已暂停'):t('Off','已关闭');
      note(box,t('Turn monitoring on under Risk to run a review.','请在风险页开启监测后重新分析。'));
      return;
    }
    const reading=monitor(),risk=r?.risk;
    const unavailable=risk?.gate==='incomplete';
    const current=fresh&&!issue;
    const justFailed=unavailable&&!issue&&lastRun===r.at&&Date.now()-r.at<90000;
    const showPick=current&&risk.gate==='clear'&&pick;
    const check=[value.inspection,reading,r?.risk&&{at:r.at,risk:r.risk}]
      .filter(x=>x?.risk&&Number.isFinite(x.at)).sort((a,b)=>b.at-a.at);
    const latest=check[0],account=check.find(x=>x.risk.lpSummary);
    const position=account?.risk.lpSummary.nearest;
    const dataAt=position?.at||account?.at;
    const outdated=dataAt&&Date.now()-dataAt>90000;
    const observed=()=>{
      if(!account)return;
      stamp((outdated?t('Past risk check · ','历史风险检查 · '):t('Risk check · ','风险检查 · '))+date(dataAt));
      const edgeUsd=account.risk.lpSummary.vsHoldingUsd;
      if(Number.isFinite(edgeUsd))note(box,t('Open LPs vs holding, including earnings · ','持仓含收益相对持币 · ')+delta(edgeUsd));
      if(!position){exposure(box,account.risk);return;}
      const lower=Math.abs(position.toLowerPct),upper=Math.abs(position.toUpperPct);
      const near=lower<=upper,move=(near?lower:upper).toFixed(1)+'%';
      const edge=near?t('lower','下'):t('upper','上');
      const outside=position.inRange===false;
      title(position.pair+' · '+position.chain.toUpperCase()+' · '+
        (outside?t('Outside range','区间外'):position.inRange===true?t('In range','区间内'):t('LP position','LP 仓位')));
      const prices=node('p','agent-help analyst-position','');
      prices.append(node('span','',t('Price ','价格 ')+num(position.price)),
        node('span','',t('Your range ','持仓区间 ')+num(position.lower)+' – '+num(position.upper)));
      box.append(prices);
      if(outside)note(box,t('This position earns no new swap fees outside the range. Check the cost of moving it back.',
        '超出区间时无法赚取新增交易手续费，请评估重新调整的成本。'));
      else if(position.inRange===true)note(box,zh?'价格'+(near?'下跌':'上涨')+move+' 将触及'+edge+'限。':
        'A '+move+(near?' fall':' rise')+' reaches the '+edge+' edge. Beyond it, swap fees stop.');
      exposure(report,account.risk);
    };
    badge.textContent=issue?t('No new result','暂无新结果'):!r?t('Position check','仓位检查'):
      !fresh&&!justFailed?t('Saved review','已保存分析'):unavailable?t('Waiting for data','等待数据'):
      ai==='reviewed'?t('OpenAI reviewed','OpenAI 已分析'):t('Calculated','计算结果');
    if(current&&!unavailable)badge.dataset.state='ready';
    if(!current&&!justFailed){
      observed();
      if(latest?.risk.gate==='debt'){
        const loan=latest.risk.loans?.find(l=>l.breach||l.stressBreach);
        if(loan)note(box,loan.market+t(' · Loan health ',' · 借贷健康度 ')+loan.health.toFixed(2)+
          t(' falls to ',' 在抵押品下跌 15% 后降至 ')+(loan.stressed??loan.health*.85).toFixed(2)+t(' under a 15% collateral drop. Check Risk first.','。请先查看风险。'));
      }
      if(value.inspection?.risk.gate==='incomplete')
        note(box,t('The new check is incomplete. Each earlier reading keeps its own time.','最新检查尚未完成。历史数据保留原时间。'));
      if(r){
        stamp((issue?t('Previous review · ','之前的分析 · '):t('Last review · ','上次分析 · '))+date(r.at));
        // Keep the decision and why it mattered. Never promote an expired
        // simulation to an active range or label the old rate as current.
        if(risk.gate==='debt')note(box,t('Borrowing risk took priority. A loan crossed its limit in the review or stress test.',
          '上次分析优先提示借贷风险。借贷在当时或压力测试中超出限制。'));
        else if(risk.gate==='policy')note(box,t('Your limits ruled out a new LP.','当时的限制不允许新增 LP。'));
        else if(unavailable)note(box,t('That review lacked verified risk data. No personal range was selected.',
          '当时风险数据未通过核实，未选择个人区间。'));
        else if(pick){
          note(box,t('The review compared ','当时比较了 ')+r.screened+t(' pools and highlighted ',' 个池，重点为 ')+
            pick.chain.toUpperCase()+' · '+pick.pair+' · '+num(pick.fee/10000)+'%'+
            (Number.isFinite(pick.width)?' (±'+num(pick.width)+'%)':'')+t(' for simulation.',' 的模拟。'));
          if(pick.downside<0&&pick.daily>0)note(box,t('For each $1,000 then, the estimate was ',
            '按当时每 $1,000 模拟，预计区间内每日毛收益 ')+usd(pick.daily)+
            t(' gross per day in range. A 15% move could have left principal ','。价格变动 15% 时，本金可能落后持币 ')+
            usd(-pick.downside)+t(' behind holding.','。'));
          note(report,t('Historical simulation at ','历史模拟时间 ')+date(r.at)+t(' · quote expired',' · 报价已过期'));
          metric(t('Range at the time','当时区间'),num(pick.lower)+' – '+num(pick.upper));
          metric(t('Est. daily gross per $1,000 then','当时每 $1,000 预计日毛收益'),usd(pick.daily));
          metric(t('Principal vs holding under ±15% then','当时 ±15% 压力下本金相对持币'),delta(pick.downside));
        }else note(box,ai==='reviewed'&&r.ai.index===-1?t('The last review favored waiting.','上次分析建议等待。'):
          t('No suitable pool was verified in that review.','上次分析未确认合适的资金池。'));
      }else if(!account)note(box,t('Select Review now to compare pools and check your positions.','选择立即分析来比较资金池和检查仓位。'));
      if(dataAt&&!outdated)timer=setTimeout(render,Math.min(90001,dataAt+90005-Date.now()));
    }else{
      stamp((lastRun===r.at?t('Review complete · ','分析完成 · '):t('Last review · ','上次分析 · '))+date(r.at));
      timer=setTimeout(render,Math.min(90001,(justFailed?r.at+90000:r.validUntil)-Date.now()+5));
      if(unavailable){
        const reasons={connection:t('unavailable','暂不可用'),timeout:t('timed out','请求超时'),
          expired:t('reading expired','读数过期'),sync:t('history is syncing','历史同步中'),
          prices:t('missing prices','缺少价格'),position:t('positions do not match','仓位不一致'),invalid:t('invalid reply','回复无效')};
        const gaps=[];
        if(risk.gaps.some(k=>k.startsWith('LP')))gaps.push(['LP Book',r.checks?.lp]);
        if(risk.gaps.some(k=>!k.startsWith('LP')))gaps.push(['Morpho',r.checks?.loans]);
        title(t('Wait for verified risk data','请等待风险数据核实'));
        note(box,gaps.map(([name,code])=>name+' · '+(reasons[code]||t('unverified','尚未核实'))).join(' / '));
        const example=r.comparisons?.find(c=>[c.lower,c.upper,c.week,c.downside,c.at].every(Number.isFinite)&&
          c.at+90000>Date.now()&&(!c.end||c.end>Date.now()));
        if(current&&example){
          note(report,t('Market example only · ','仅为市场示例 · ')+example.chain.toUpperCase()+' · '+
            example.pair+' · '+num(example.fee/10000)+'% · '+date(example.at));
          metric(t('±10% price range','±10% 价格区间'),num(example.lower)+' – '+num(example.upper));
          metric(t('Up to 7 days gross per $1,000 in range','区间内每 $1,000 最多 7 天预计毛收益'),usd(example.week));
          metric(t('Principal vs holding at ±15%','±15% 情景下本金相对持币'),delta(example.downside));
        }
        note(report,t('No personalized range or OpenAI charge for this check. Monitoring continues automatically.',
          '本次未提供个人区间建议，未使用 OpenAI 额度。系统会继续自动监测。'));
      }else if(risk.gate==='debt'){
        title(t('Review borrowing risk first','优先检查借贷风险'));
        note(box,t('A loan crosses your limit now or after a 15% collateral drop. Check Risk before adding liquidity.',
          '目前或抵押品下跌 15% 时，借贷会超过您的限制。增加流动性前请先查看风险。'));
      }else if(risk.gate==='policy'){
        title(t('Your limits rule out a new LP','您的限制不允许新增 LP 仓位'));
      }else if(showPick){
        title(t('Simulated range','模拟区间')+' · '+pick.chain.toUpperCase()+' · '+pick.pair+' · '+num(pick.fee/10000)+'%');
        const figures=node('div','analyst-figures','');
        for(const [name,amount] of [[t('Price range','价格区间'),num(pick.lower)+' – '+num(pick.upper)],
          [t('Est. gross / day per $1,000','每 $1,000 预计日毛收益'),usd(pick.daily)]]){
          const item=node('div','','');item.append(node('small','',name),node('b','',amount));figures.append(item);
        }
        box.append(figures);
        note(box,t('Only while in range, before costs. No trade was placed.','仅限区间内，未扣费用。没有执行交易。'));
        if(Number.isFinite(pick.downside)&&pick.downside<0)note(box,t('With a 15% price move, principal could trail holding by ',
          '价格波动 15% 时，本金可能落后持币 ')+usd(-pick.downside)+t(' per $1,000 before fees.','（每 $1,000，未计手续费）。'));
        metric(t('7-day gross estimate','7 天预计毛收益'),usd(pick.week));
        metric(t('Worst difference vs holding at ±15%','价格变动 ±15% 时相对持币最差差额'),delta(pick.downside));
        note(report,t('The comparison weighs income against principal losses relative to holding the same tokens. Gas, trading and borrowing costs reduce returns.',
          '比较收益与同币持有时的本金差额。网络、交易及借款费用会降低回报。'));
        if(pick.end)metric(t('Rewards end','奖励截止'),date(pick.end));
      }else{
        title(ai==='reviewed'&&r.ai.index===-1?t('OpenAI suggests waiting','OpenAI 建议等待'):
          t('No suitable range right now','目前没有合适的区间'));
        if(!r.screened)note(box,t('No pool had both a fresh quote and a usable income estimate.','尚无同时具备最新报价与有效收益估算的资金池。'));
      }
      const caution={range:t('Income can stop outside the range.','超出区间可能停止收益。'),
        price:t('A price move can erase the income advantage.','价格波动可能抵消收益优势。'),
        competition:t('New liquidity can reduce your share.','新增流动性可能降低收益份额。'),
        costs:t('Check whether income covers entry and reset costs.','请检查收益能否覆盖建仓及调整成本。'),
        campaign:t('Rewards end with the campaign.','激励活动结束后奖励将停止。'),
        concentration:t('Much of your LP capital is in one pool.','LP 资金集中于单个池。')};
      if(caution[r.ai?.caution])note(showPick?report:box,caution[r.ai.caution]);
      if(ai==='daily_limit')note(box,t('Calculation only. Four manual AI reviews used. Resets at midnight MYT.','仅计算。今日已用四次手动 AI 分析，马来西亚时间午夜重置。'));
      if(ai==='duplicate')note(box,t('Recalculated without a second OpenAI request this minute.','已重新计算，本分钟没有再次请求 OpenAI。'));
      if(ai==='budget')note(box,t('Monthly allowance reached. Showing calculations only.','本月额度已用完，仅显示计算结果。'));
      if(!configured||['unavailable','invalid','key_rejected','limited'].includes(ai))
        note(box,t('OpenAI unavailable. Showing calculations only.','OpenAI 暂不可用，仅显示计算结果。'));
      const compared=r.comparisons?.length||r.screened;
      if(compared)note(report,t('Pools compared · ','已比较的资金池 · ')+compared+(r.sources?.length?' · '+r.sources.join(' / '):''));
      if(position&&!showPick)observed();
      else exposure(report,risk);
      if(risk.loans?.length){
        const loan=risk.loans.reduce((a,b)=>a.health<b.health?a:b);
        note(risk.gate==='debt'?box:report,loan.market+t(' · health ',' · 健康度 ')+loan.health.toFixed(2)+
          ' → '+(loan.health*.85).toFixed(2)+t(' if collateral drops 15% against debt.','（抵押品相对债务下跌 15%）。'));
      }
    }
    // Keep lifetime results separate from forecasts. A missing value is never zero.
    const history=r?.history,totals=r?.learning?.totals,closed=reading?.closed;
    if(current&&position&&showPick)note(report,position.pair+t(' · your range ',' · 持仓区间 ')+num(position.lower)+' – '+num(position.upper));
    const edge=history?.count?history.edgeUsd:totals?.count?totals.edge:closed?.edge;
    const count=history?.count||totals?.count||closed?.count;
    if(count&&Number.isFinite(edge)&&edge!==0){
      const direction=edge<0?t('Holding finished ahead by ','持币领先 '):t('LPs finished ahead by ','LP 领先 ');
      note(box,direction+usd(Math.abs(edge))+t(' across ','，共 ')+count+t(' closed LPs.',' 个已平仓 LP。'));
      note(report,t('Compared with holding the same tokens. Unverified costs are excluded.','与持有相同代币比较。未计入未经核实的成本。'));
    }
    const where=history?.count||current&&!unavailable?report:box;
    if(history?.count)note(where,t('LP Book · beat holding on ','LP 账本 · 优于持币 ')+history.beatHold+' / '+history.count+
      t(' closes · ',' 个平仓 · ')+delta(history.edgeUsd)+t(' vs holding',' 相对持币'));
    else if(totals?.count)note(where,t('Recorded LP history · ','已记录 LP 历史 · ')+totals.count+
      t(' closes · ',' 个平仓 · ')+delta(totals.edge)+t(' vs holding',' 相对持币'));
    else if(closed?.count)note(where,t('LP Book at ','LP 账本记录于 ')+date(closed.at)+t(' · beat holding on ',' · 优于持币 ')+
      closed.beat+' / '+closed.count+t(' closes · ',' 个平仓 · ')+delta(closed.edge)+t(' vs holding',' 相对持币'));
    const week=r?.learning?.weekly;
    if(week?.current?.count)metric(t('Week vs holding through ','截至当周相对持币 ')+date(week.until-60000).split(',')[0],delta(week.current.edge));
  };
  function reason(error){
    if(error.status===429)return /limited to four/.test(error.message)?'daily':'limit';
    if(error.status===409)return /review is (already )?in progress/i.test(error.message)?'busy':'changed';
    return 'connection';
  }
  function inspect(){
    if(root.hidden||document.hidden||Date.now()-checkedAt<45000)return;
    if(pending&&!running){inspectPending=true;return;}
    if(value?.enabled&&!value.paused)return load();
  }
  async function load(manual=false){
    // A click takes priority over a background status poll. Only the newest
    // request may publish or change controls, including after sign-out.
    if(!authenticated()||running||pending&&!manual)return;
    const ticket=++version,active=()=>ticket===version&&authenticated();
    const before=value?.latest?.at||0;
    pending=true;running=manual;
    if(manual){lastRun=null;issue=null;render();}
    try{
      let analyst;
      try{
        const refresh=!manual&&!root.hidden&&!document.hidden&&value?.enabled&&!value.paused&&Date.now()-checkedAt>=45000;
        if(refresh)checkedAt=Date.now();
        ({analyst}=await request(manual?'analystReview':'analystStatus',manual?{focus:'balanced'}:refresh?{inspect:true}:{}));
      }catch(error){
        if(!active())return;
        if(!manual){issue??='status';return;}
        const cause=reason(error);
        if(cause!=='busy'&&cause!=='connection'){issue=cause;return;}
        // A response can be lost after a successful commit. Check status
        // only. Replaying the original POST could make a second paid call.
        waiting=true;render();
        const deadline=Date.now()+(cause==='busy'?40000:5000);
        for(let n=0;n<12&&active();n++){
          if(n||cause==='busy')await new Promise(resolve=>setTimeout(resolve,3000));
          if(!active())return;
          try{({analyst}=await request('analystStatus'));}catch{break;}
          if(analyst?.latest?.at>before||analyst?.paused||Date.now()>=deadline)break;
        }
        if(!active())return;
        if(!(analyst?.latest?.at>before)){issue=cause;return;}
      }
      if(!active())return;
      if(!analyst||manual&&!(analyst.latest?.at>before)){
        issue=manual?'unchanged':issue||'status';return;
      }
      if(before&&analyst.latest?.at<before)return;
      if(!manual&&!analyst.inspection&&analyst.enabled&&!analyst.paused&&value?.inspection)
        analyst.inspection=value.inspection;
      value=analyst;
      if(manual||issue==='status'||analyst.latest?.at>before)issue=null;
      if(manual){
        if(!waiting)lastRun=analyst.latest.at;
        root.querySelector('details').open=false;
      }
    }finally{
      if(ticket===version){
        pending=false;running=false;waiting=false;render();
        if(inspectPending){inspectPending=false;inspect();}
      }
    }
  }
  $('analystRun').addEventListener('click',()=>load(true));
  window.addEventListener('tf-language-change',render);
  return {load,inspect,clear(){
    checkedAt=0;inspectPending=false;
    version++;pending=false;running=false;waiting=false;issue=null;lastRun=null;value=null;clearTimeout(timer);
    for(const id of ['analystSummary','analystState','analystReport','analystError','analystBudget'])$(id).replaceChildren();
    root.querySelector('details').open=false;
    $('analystRun').disabled=true;
  }};
}
