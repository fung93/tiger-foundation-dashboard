/* This panel only reads owner-authenticated POST responses. Keep no data
   on disk and invalidate late completions when the private view closes. */
export function installAnalyst({request,authenticated,date,monitor=()=>null}){
  const $=id=>document.getElementById(id),root=$('agentAnalyst');
  const node=(tag,cls,text)=>{const el=document.createElement(tag);el.className=cls;el.textContent=text;return el;};
  const usd=n=>Number.isFinite(n)?n.toLocaleString('en-US',{style:'currency',currency:'USD'}):'—';
  const delta=n=>Number.isFinite(n)?(n>0?'+':'')+usd(n):'—';
  const num=n=>n.toLocaleString('en-US',{maximumSignificantDigits:6});
  const pct=n=>Number.isFinite(n)?n.toFixed(1)+'%':'—';
  let version=0,value=null,timer,pending=false,running=false,lastRun=null,issue=null,waiting=false;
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
    let report=$('analystReport');
    $('learningReport').replaceChildren();
    box.replaceChildren();report.replaceChildren();
    $('analystTitle').textContent=t('Investment analyst','投资分析');
    $('evidenceTitle').textContent=t('Results and weekly review','实际表现与每周回顾');
    $('analystMore').textContent=t('Compare pools and ranges','比较资金池与区间');
    $('analystRun').textContent=running?t('Reviewing…','分析中…'):t('Review now','立即分析');
    $('analystRun').disabled=running||paused||!enabled;
    $('analystFocus').disabled=running;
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
    const positionLine=risk=>{
      const lp=risk.lpSummary;
      if(!lp)return;
      note(box,t('Open LPs · ','未平仓 LP · ')+lp.open+t(' · principal ',' · 本金 ')+usd(lp.principalUsd)+
        (lp.open&&Number.isInteger(lp.outside)?t(' · outside range ',' · 区间外 ')+lp.outside:''));
    };
    // A separate timestamp keeps the five-minute monitor out of the pool
    // calculations. Never turn these observations into a new recommendation.
    const showMonitor=()=>{
      const reading=monitor(),risk=reading?.risk;
      const closed=reading?.closed;
      if(closed?.count&&!r?.history.count&&!r?.learning?.totals?.count)
        note(box,t('LP Book at ','LP 账本记录于 ')+date(closed.at)+t(' · beat holding on ',' · 优于持币 ')+
          closed.beat+' / '+closed.count+t(' closes · ',' 个平仓 · ')+delta(closed.edge)+t(' vs holding',' 相对持币'));
      if(!risk||risk.gaps.length||!Number.isFinite(reading.at))return;
      box.append(node('span','review-date',(Date.now()-reading.at>600000?t('Past risk check · ','历史风险检查 · '):
        t('Risk check · ','风险检查 · '))+date(reading.at)));
      positionLine(risk);
      if(!risk.lpSummary&&Number.isFinite(risk.concentration))
        note(box,t('Largest pool · ','最大资金池 · ')+pct(risk.concentration)+t(' of LP principal',' 的 LP 本金'));
      if(risk.loans.length){
        const lowest=risk.loans.reduce((a,b)=>a.health<b.health?a:b);
        note(box,lowest.market+t(' · loan health ',' · 借贷健康度 ')+lowest.health.toFixed(2)+' · LTV '+pct(lowest.ltvPct));
      }else note(box,t('No outstanding Morpho debt at this check.','本次检查时没有未偿还的 Morpho 债务。'));
    };
    if(running){
      badge.textContent=t('Checking readings…','核实数据中…');
      badge.dataset.state='';
      note(box,waiting?t('Checking for a completed review…','正在获取已完成的分析…'):
        t('Checking loans, LP positions and pool quotes…','正在检查借贷、LP 仓位及资金池报价…'));
      showMonitor();
      return;
    }
    if(!enabled||paused)note(box,t('Scheduled analysis is off.','自动分析已暂停。'));
    else if(!r)note(box,t('Review current lending risk and compare LP ranges across three chains.','查看当前借贷风险，比较三条链的 LP 区间。'));
    if(!configured)note(box,t('Add INVESTOR_OPENAI_KEY to the private Worker. Calculations work without it.','请在私有 Worker 配置 INVESTOR_OPENAI_KEY。基础计算仍可使用。'));
    const empty=r?.risk.gate==='incomplete'&&!r.comparisons?.length&&!r.picks.length;
    const archivedEmpty=empty&&!fresh&&lastRun!==r.at;
    if(issue||archivedEmpty){
      badge.textContent=issue?t('No new result','暂无新结果'):t('Previous check','上次检查');
      badge.dataset.state='';
    }
    if(issue||!r||empty)showMonitor();
    if(!r){
      note($('learningReport'),t('Your first review will show the available LP history here.','首次分析后将在此显示可用的 LP 历史。'));
      return;
    }
    if(fresh)timer=setTimeout(render,Math.min(90001,r.validUntil-Date.now()+5));
    const risk=r.risk;
    const lead=issue?t('Previous review','之前的分析'):lastRun===r.at?t('Review complete','分析完成'):t('Last review','上次分析');
    if(archivedEmpty){
      note(box,date(r.at)+t(' · No verified comparison was available then.',' · 当时没有已核实的比较结果。'));
      if(!issue&&!paused&&enabled)note(box,t('Select Review now to check current pools.','选择立即分析，检查当前资金池。'));
    }else{
      box.append(node('span','review-date',lead+' · '+date(r.at)+' · '+(fresh?t('Current','当前'):t('Historical snapshot','历史快照'))));
      const title=risk.gate==='debt'?t('Review borrowing risk first','优先检查借贷风险'):
        risk.gate==='policy'?t('Your limits block a new LP suggestion','个人限制暂停新 LP 建议'):
        risk.gate==='incomplete'?(r.comparisons?.length?t('Market comparison','市场比较'):t('Portfolio review','投资组合回顾')):
        pick?(['daily_limit','duplicate'].includes(ai)?t('Calculated range','计算区间'):t('Paper study','模拟研究'))+' · '+pick.chain.toUpperCase()+' · '+pick.pair:
        ai==='reviewed'&&r.ai.index===-1?t('OpenAI chose to wait','OpenAI 建议等待'):
        r.screened?t('No current range selected','未选出当前区间'):t('No verified pool to compare','暂无可比较的已验证资金池');
      box.append(node('strong','analyst-lead',title));
      if(ai==='daily_limit')note(box,t('Today’s four manual reviews are used. These calculations use no extra OpenAI credit. The limit resets at midnight MYT.','今日四次手动分析已用完，本次计算不消耗额外 OpenAI 额度。马来西亚时间午夜重置。'));
      if(ai==='duplicate')note(box,t('Recalculated without a second OpenAI request this minute.','已重新计算，本分钟没有再次请求 OpenAI。'));
      positionLine(risk);
      if(risk.gaps.length){
        const reasons={
          connection:t('service unavailable','服务暂不可用'),timeout:t('request timed out','请求超时'),
          expired:t('reading expired','读数已过期'),sync:t('wallet history is syncing','钱包历史同步中'),
          prices:t('some prices are missing','部分价格缺失'),position:t('open positions could not be reconciled','未能核对所有持仓'),
          invalid:t('invalid response','返回数据无效'),incomplete:t('incomplete reading','数据不完整')
        };
        const msg=(name,code)=>name+' · '+(reasons[code]||reasons.incomplete);
        if(risk.gaps.some(s=>s.startsWith('LP')))note(box,msg('LP Book',r.checks?.lp));
        if(risk.gaps.some(s=>!s.startsWith('LP')))note(box,msg('Morpho',r.checks?.loans));
        if(r.comparisons?.length){
          note(box,t('For each $1,000 in a simulated ±10% range, estimated gross income over seven days if conditions hold.','按每笔 $1,000、±10% 模拟区间估算，假设市场条件不变，展示七天毛收益。'));
          for(const c of r.comparisons){
            const line=node('div','analyst-line','');
            line.append(node('span','',c.chain.toUpperCase()+' · '+c.pair+' · '+num(c.fee/10000)+'%'),
              node('strong','',(c.kind==='rewards'?t('Rewards ','奖励 '):t('Fees ','手续费 '))+usd(c.week)));
            box.append(line);
          }
          if(!fresh)note(box,t('Historical comparison. Refresh for current prices.','历史比较，请刷新获取现价。'));
        }
        note(box,t('Personalized ranges wait for verified risk readings. This check used no OpenAI credit.','核实风险后再提供个人区间建议。本次检查未使用 OpenAI 额度。'));
      }else if(!fresh)box.append(node('p','agent-help review-warning',t('These quotes have expired. Review again for current prices.','报价已过期，请重新分析以获取现价。')));
      if(risk.gate==='debt')note(box,t('Check loan headroom before adding exposure. Ranges are simulations only.','增加敞口前请先检查借贷安全余量。区间仅用于模拟。'));
      if(!r.screened&&risk.gate==='clear')note(box,t('No eligible pool had a fresh quote and a usable income estimate.','暂无同时具备有效报价与收益估算的合适资金池。'));
      if(risk.loans.length){
        const loan=risk.loans.reduce((a,b)=>a.health<b.health?a:b),weakest=loan.health;
        note(box,loan.market+' · '+t('Lowest loan health ','最低借贷健康度 ')+weakest.toFixed(2)+t(' → ',' → ')+(weakest*.85).toFixed(2)+
          t(' if collateral falls 15% against debt.','（抵押品相对债务下跌 15%）。'));
        note(box,'LTV '+pct(loan.ltvPct)+' / '+pct(loan.lltvPct)+t(' liquidation threshold · oracle buffer ',' 清算线 · 预言机缓冲 ')+pct(loan.bufferPct));
      }
      if(pick&&risk.gate==='clear'){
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
      if(caution[r.ai.caution])note(box,caution[r.ai.caution]);
      if(['unavailable','invalid','key_rejected','limited'].includes(ai))note(box,t('OpenAI review unavailable. Showing calculations only.','OpenAI 暂不可用，仅显示计算结果。'));
      const compared=r.comparisons?.length||r.screened;
      if(compared)note(box,t('Pools compared · ','已比较的资金池 · ')+compared+(r.sources.length?' · '+r.sources.join(' / '):''));
    }
    if(r.history.count)note(box,t('LP Book · beat holding on ','LP 账本 · 优于持币 ')+r.history.beatHold+' / '+r.history.count+
      t(' closes · ',' 个平仓 · ')+delta(r.history.edgeUsd)+t(' vs holding',' 相对持币'));
    else if(r.learning?.totals?.count){
      const totals=r.learning.totals;
      note(box,t('Recorded LP history · ','已记录 LP 历史 · ')+totals.count+t(' closes · ',' 个平仓 · ')+delta(totals.edge)+t(' vs holding',' 相对持币'));
    }
    if(!fresh&&r.picks.length)note(report,t('Historical estimates from ','历史估算时间 ')+date(r.at));

    heading(t('LP exposure','LP 风险敞口'));
    metric(t('Largest share of open LP principal','最大单池本金占比'),pct(risk.concentration));
    if(!risk.gaps.length)metric(t('Positions outside range','区间外仓位'),risk.lpSummary?risk.lpSummary.outside??'—':risk.outside);
    if(r.picks.length){
      heading(t('Equal $1,000 deposits · paper only','各模拟投入 $1,000'));
      note(report,t('Ranges tested at ±5%, ±10% and ±20%. Compare seven days of gross income with the worst principal difference from holding at ±15%. The screen ranks half the income plus that difference.','比较 ±5%、±10% 和 ±20% 区间。下列为七天毛收益，以及价格变动 ±15% 时相对持币最差的本金差额。按半数毛收益加本金差额排序。'));
      const focusLabel={risk:t('Smaller stress loss first','压力损失较小者优先'),income:t('Higher weekly income first','周收入较高者优先'),learning:t('More past closes first','历史平仓较多者优先')};
      if(focusLabel[r.focus])note(report,focusLabel[r.focus]);
      for(const p of r.picks){
        const label=p.chain.toUpperCase()+' · '+p.pair+' · '+num(p.fee/10000)+'%';
        metric((p===pick&&!['daily_limit','duplicate'].includes(ai)?t('Study · ','跟踪 · '):'')+label,num(p.lower)+' – '+num(p.upper));
        if(r.focus==='learning')note(report,t('Previous closes ','历史平仓 ')+p.prior);
        note(report,t('7 days ','7 天 ')+usd(p.week)+t(' · stress vs holding ',' · 压力情景与持币差额 ')+delta(p.downside)+
          (p.end?t(' · KAT ends ',' · KAT 结束 ')+date(p.end):'')+(p.widened?t(' · widened after prior misses',' · 根据历史结果扩大区间'):''));
      }
    }
    report=$('learningReport');
    const learned=r.learning;
    if(learned){
      const w=learned.weekly,totals=learned.totals;
      heading(t('Week ending ','截至 ')+date(w.until-60000).split(',')[0]);
      if(w.current.count){
        metric(t('Closed LPs · net','已平仓 LP · 净损益'),w.current.count+' · '+delta(w.current.net));
        metric(t('Income · vs holding','收益 · 相对持币'),usd(w.current.income)+' · '+delta(w.current.edge));
      }else note(report,t('No verified closes recorded for that week.','该周没有已验证的平仓记录。'));
      if(w.previous.count)metric(t('Previous week vs holding','上周相对持币'),delta(w.previous.edge));
      metric(t('Openings · previous → last week','开仓 · 前一周 → 上周'),w.priorActions.open+' → '+w.actions.open);
      metric(t('Possible resets · previous → last week','可能调整区间 · 前一周 → 上周'),w.priorActions.reset+' → '+w.actions.reset);
      if(w.paperChecks)metric(t('7-day simulations behind holding','7 天模拟落后持币'),w.paperMisses+' / '+w.paperChecks);
      if(w.sample)note(report,t('Review uses up to 30 closes through week end.','回顾参考周末前最近 30 个平仓。'));
      if(w.caution)note(report,t('Recent LPs lagged holding. Compare against holding before chasing fees.','近期 LP 落后持币。追求手续费前先比较持币表现。'));
      if(w.wider)note(report,t('Time in range averaged below 80%. Compare wider ranges.','平均区间内时间低于 80%，应比较更宽的区间。'));
      if(w.overestimated)note(report,t('Earlier forecasts overstated income. Give less weight to headline APR.','以往预测高估收益，降低对预估年化的依赖。'));
      if(!w.caution&&!w.wider&&!w.overestimated)note(report,t('No change suggested by the evidence this week.','本周证据未提示需要调整。'));
      const names={open:t('Opened','开仓'),close:t('Closed','平仓'),add:t('Added','追加'),remove:t('Reduced','减仓'),
        reset:t('Possible range reset','可能调整区间'),buy:t('Bought','买入'),sell:t('Sold','卖出'),
        debtUp:t('Debt shares rose','借款份额增加'),debtDown:t('Debt shares fell','借款份额减少'),
        avUp:t('Balance rose','持仓增加'),avDown:t('Balance fell','持仓减少')};
      heading(t('Recent activity','近期动态'));
      if(learned.missing.length)note(report,t('Latest readings unavailable · ','最新数据不可用 · ')+learned.missing.join(', '));
      for(const item of learned.recent.slice(0,5)){
        metric(names[item.kind]+' · '+item.name,Number.isFinite(item.usd)?usd(item.usd):item.amount??'');
        note(report,date(item.at)+(item.discussedAt?t(' · related chat, link unconfirmed · ',' · 相关对话，关联未证实 · ')+date(item.discussedAt):''));
      }
      if(!learned.recent.length)note(report,t('Waiting for verified activity.','等待已验证的动态。'));
      heading(t('Recorded outcomes','已记录的实际表现'));
      metric(t('Average time in range','平均区间内时间')+' · '+totals.ranged,pct(totals.inside));
      metric(t('Principal vs holding before income','不含收益的本金相对持币差额'),delta(totals.il));
      metric(t('Matching studies · same pool and ticks','匹配研究 · 同池同区间'),totals.matched);
      if(totals.measured)metric(t('Actual minus estimated APR','实际年化减预估年化')+' · '+totals.measured,
        totals.error.toFixed(2)+t(' pp',' 个百分点'));
      else note(report,t('APR accuracy needs a fee estimate saved before entry, a matching range within 24 hours and at least one hour at unchanged capital.','年化准确度需要开仓前保存的手续费预测，24 小时内区间相符且本金不变至少一小时。'));
      for(const x of learned.last.slice(0,3)){
        metric(x.name+' · '+date(x.at),delta(x.net));
        note(report,t('Income ','收益 ')+usd(x.income)+t(' · vs holding ',' · 相对持币 ')+delta(x.edge)+t(' · in range ',' · 区间内 ')+pct(x.inside)+
          (x.actual!==null?t(' · booked APR ',' · 实际年化 ')+pct(x.actual):'')+(x.estimate!==null?t(' · estimated ',' · 预计 ')+pct(x.estimate):''));
        if(x.identifiedGas)note(report,t('Identified transaction gas · ','已识别交易网络费 · ')+
          x.identifiedGas.amount.toPrecision(4)+' '+x.identifiedGas.token+t(' · excluded from net',' · 未从净损益中扣除'));
      }
    }
    const h=r.history,b=h.test;
    heading(t('LP Book · closed positions','LP 账本 · 已关闭仓位'));
    if(h.count){
      metric(t('Beat holding','优于持币'),h.beatHold+' / '+h.count);
      metric(t('Income','收益'),usd(h.incomeUsd));
      metric(t('Book result','账本损益'),delta(h.bookNetUsd));
      metric(t('Difference from holding','相对持币差额'),delta(h.edgeUsd));
      note(report,t('Historical totals exclude unverified costs.','历史汇总未扣未核实成本。')+
        (r.omitted?t(' Limited to 100 recent closes.',' 仅含最近 100 个平仓。'):''));
    }else note(report,t('No verified closed positions available for this review.','本次分析没有可用的已核实平仓记录。'));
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
  function reason(error){
    if(error.status===429)return /limited to four/.test(error.message)?'daily':'limit';
    if(error.status===409)return /review is (already )?in progress/i.test(error.message)?'busy':'changed';
    return 'connection';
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
        ({analyst}=await request(manual?'analystReview':'analystStatus',manual?{focus:$('analystFocus').value}:{}));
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
      value=analyst;
      if(manual||issue==='status'||analyst.latest?.at>before)issue=null;
      if(manual){
        if(!waiting)lastRun=analyst.latest.at;
        root.querySelector('details').open=!!analyst.latest.picks?.length;
      }
    }finally{
      if(ticket===version){pending=false;running=false;waiting=false;render();}
    }
  }
  $('analystRun').addEventListener('click',()=>load(true));
  window.addEventListener('tf-language-change',render);
  return {load,clear(){
    version++;pending=false;running=false;waiting=false;issue=null;lastRun=null;value=null;clearTimeout(timer);
    for(const id of ['analystSummary','analystState','analystReport','analystError','analystBudget','learningReport'])$(id).replaceChildren();
    root.querySelector('details').open=false;
    $('evidence').open=false;
    $('analystRun').disabled=true;
  }};
}
