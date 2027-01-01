// The signed-in page and drawer share the same server-side conversation.
// No private data goes into the browser cache or persistent browser storage.
export function installChat({request,authenticated,date,analyst}){
  const $=id=>document.getElementById(id);
  const zh=()=>window.TFI18n?.getLanguage()==='zh-CN'||document.documentElement.lang==='zh-CN';
  const t=(en,cn)=>zh()?cn:en;
  const node=(tag,cls,text)=>{const n=document.createElement(tag);n.className=cls;n.textContent=text;return n;};
  const panels={Chat:'chatPanel',Insights:'agentAnalyst',Risk:'riskPanel'};
  let state=null,pending=false,epoch=0,retry=null,sending=null;
  // A long reply can be taller than the entire thread on a phone. Keep
  // the beginning of the answer and its date in view when it arrives.
  function revealReply(){
    const thread=$('thread'),answer=thread.lastElementChild?.querySelector('.chat-answer');
    if(!answer){thread.scrollTop=thread.scrollHeight;return;}
    const start=thread.scrollTop+answer.getBoundingClientRect().top-thread.getBoundingClientRect().top;
    thread.scrollTop=Math.max(0,start-38);
  }
  function show(name){
    for(const [tab,panel] of Object.entries(panels)){
      $(panel).hidden=tab!==name;
      $('tab'+tab).setAttribute('aria-pressed',String(tab===name));
    }
    $('notifications').hidden=name!=='Notifications';
    $('bell').setAttribute('aria-pressed',String(name==='Notifications'));
    if(name==='Insights')analyst.inspect();
    if(name==='Chat')revealReply();
  }
  for(const name of Object.keys(panels))$('tab'+name).onclick=()=>show(name);

  function resultLabel(status){
    const labels={
      answered:t('OpenAI answer','OpenAI 回答'),
      key_missing:t('OpenAI key missing','尚未配置 OpenAI 密钥'),
      key_rejected:t('OpenAI rejected the key','OpenAI 拒绝了密钥'),
      limited:t('OpenAI usage limit reached','已达 OpenAI 用量限制'),
      duplicate:t('This message was already submitted. Check the chat before retrying.','该问题已经发送，请先检查聊天记录。'),
      invalid:t('OpenAI returned an unusable response. Please try again.','OpenAI 回复无效，请重试。'),
      budget:t('Monthly allowance reached','已达每月上限'),
      input_limit:t('Question and notes exceed the size limit','问题与备注过长'),
      uncited:t('No verified web citations','未找到可验证的网页引用')
    };
    return labels[status]||t('OpenAI unavailable','OpenAI 暂不可用');
  }

  function drawTurn(turn){
    const block=node('article','chat-turn','');
    block.append(node('p','chat-question',turn.question),node('div','agent-state',(turn.rangePick?t('LP Guide · Range choice','LP 指南 · 区间选择'):turn.rangeComparison?t('LP Guide comparison','LP 指南比较'):resultLabel(turn.status))+' · '+date(turn.at)));
    const direct=turn.rangePick||turn.decision;
    const answer=node('p','chat-answer',direct?'':turn.answer);
    if(direct){
      const [lead,...rest]=turn.answer.split('\n');
      answer.append(node('strong','range-choice',lead),node('span','',rest.join('\n')));
    }
    block.append(answer);
    // The risk panel is always available. Add an extra caution here only
    // for new exposure when the answer has no built-in decision guidance.
    const caution=turn.focus?.exposure&&!turn.rangeComparison&&!turn.decision;
    if(caution&&turn.gate==='debt')block.append(node('p','agent-help',t('Review borrowing risk before adding exposure.','增加风险敞口前请检查借贷风险。')));
    if(caution&&turn.gate==='incomplete')block.append(node('p','agent-help',t('Some readings were unavailable. Check coverage before acting.','部分数据不可用，操作前请核实。')));
    if(turn.research&&turn.research!=='cited')block.append(node('p','agent-help',
      turn.research==='budget'?t('Web search skipped to stay within your budget.','本次未进行网页搜索，以免超出预算。'):
      t('I couldn’t verify current web sources for this answer.','未能核实本次回答的最新网络资料。')));
    if(turn.study)block.append(node('p','agent-state',t('Paper study saved · ','模拟研究已保存 · ')+turn.study));
    for(const ref of turn.links||[]){
      const link=node('a','',ref.title);
      link.href=ref.url;link.rel='noopener noreferrer';link.target='_blank';
      block.append(link);
    }
    if(turn.facts.length){
      const details=node('details','','');
      details.append(node('summary','',t('Dashboard readings','仪表盘读数')+' · '+turn.facts.length));
      for(const fact of turn.facts)details.append(node('p','agent-help',fact.source+' · '+fact.detail+(fact.at?' · '+fact.at:'')));
      block.append(details);
    }
    return block;
  }

  function renderHelp(){
    $('question').placeholder=state?.turns.length?t('Continue the conversation…','继续对话…'):t('Ask anything about investing…','投资方面的问题都可以问我…');
    $('question').setAttribute('aria-label',$('question').placeholder);
    $('chatHelp').textContent=!state?.configured?
      ['localhost','127.0.0.1'].includes(globalThis.location?.hostname)?
      t('Set TIGER_LOCAL_OPENAI_KEY on this computer and restart to enable chat. Insights and Risk work without it.',
        '在本机设置 TIGER_LOCAL_OPENAI_KEY 并重新启动即可启用对话。洞察和风险仍可使用。'):
      t('To chat, add INVESTOR_OPENAI_KEY to the private Worker. You can still use Insights and Risk.',
        '请在私人 Worker 设置 INVESTOR_OPENAI_KEY 来启用对话。洞察和风险仍可使用。'):
      t('OpenAI uses your dashboard for every question. Only public topics go to web search.',
        'OpenAI 每次回答都会参考您的投资数据。网页搜索仅使用公开主题。');
    $('chatState').textContent=!state?.configured?t('Chat needs an OpenAI key','对话需要 OpenAI 密钥'):
      t('Read-only · no trades','只读 · 无法交易');
  }

  function controls(){
    const disabled=pending||!state;
    $('clearChat').disabled=disabled;
    $('sendQuestion').disabled=disabled||!state?.configured;
    $('question').readOnly=pending;
    $('sendQuestion').textContent=pending?t('Thinking…','思考中…'):t('Send','发送');
  }

  function render(){
    if(!authenticated())return;
    $('sections').setAttribute('aria-label',t('Investment agent','投资助手'));
    const names=[t('Chat','对话'),t('Insights','洞察'),t('Risk','风险')];
    Object.keys(panels).forEach((name,i)=>$('tab'+name).textContent=names[i]);
    $('chatTitle').textContent=t('Ask about your investments','咨询您的投资');
    $('clearChat').textContent=t('Clear chat','清除对话');
    $('clearChat').hidden=!state?.turns.length;
    $('learningTitle').textContent=t('Remembered from chat','对话记忆')+' · '+(state?.notes.length||0);
    $('memoryHelp').textContent=t('Your own statements help tailor answers. They never change risk limits. You can forget them here.','您的陈述只用于个性化分析，不会更改风险限制。您可以在这里删除记忆。');
    const labels={goal:t('Goal','目标'),risk:t('Risk tolerance','风险承受度'),range:t('Preferred range','偏好区间'),
      decision:t('Decision','决策'),outcome:t('Outcome','结果')};
    $('thread').replaceChildren(...(state?.turns||[]).map(drawTurn));
    if(sending){
      const progress=node('article','chat-turn','');
      progress.append(node('p','chat-question',sending.question),node('span','agent-state',
        t('Thinking…','思考中…')));
      $('thread').append(progress);
    }
    revealReply();
    $('savedNotes').replaceChildren();
    for(const item of state?.notes||[]){
      const row=node('article','note-row',''),head=node('div','investor-row','');
      const remove=node('button','text-action',t('Forget','删除'));
      remove.onclick=()=>{if(window.confirm(t('Forget this saved note?','删除此备注？')))change('forget',{id:item.id});};
      head.append(node('span','agent-state',labels[item.kind]+' · '+date(item.at)),remove);
      row.append(head,node('p','',item.text));$('savedNotes').append(row);
    }
    const budget=state?.budget;
    $('chatBudget').textContent=budget?t('Shared monthly reserve · $','本月共用预留 · $')+budget.reservedUsd.toFixed(2)+' / $'+budget.monthlyUsd:'';
    controls();renderHelp();
  }

  async function load(){
    if(pending||!authenticated())return;
    const ticket=++epoch;
    try{
      const response=await request('conversation');
      if(ticket!==epoch||!authenticated())return;
      const next=response.conversation;
      if(!next)throw Error();
      if(!state)$('chatNotice').textContent='';
      if(JSON.stringify(next)!==JSON.stringify(state)){
        state=next;render();
      }
    }catch{
      if(ticket===epoch)$('chatNotice').textContent=t('Could not load chat. Refresh under Risk to retry.','对话加载失败，请前往风险页刷新。');
    }
  }

  async function change(action,args={}){
    if(!state||pending||!authenticated())return;
    const ticket=++epoch;
    pending=true;controls();
    if(action==='ask'){
      sending=args;
      $('question').value='';
      render();
    }
    $('chatNotice').textContent='';
    try{
      const response=await request(action,args);
      if(ticket!==epoch||!authenticated())return;
      state=response.conversation;
      sending=null;
      if(action==='ask'&&state.issue){
        retry=null;
        $('question').value=args.question;
        $('chatNotice').textContent=resultLabel(state.issue);
        render();
        return;
      }
      if(action==='ask'){
        $('question').value='';retry=null;
      }
      $('chatNotice').textContent='';
      render();
      if(action==='ask')analyst.load();
    }catch(e){
      if(ticket===epoch){
        if(sending){
          $('question').value=sending.question;
          sending=null;
          render();
        }
        $('chatNotice').textContent=e.message;
      }
    }finally{if(ticket===epoch){pending=false;controls();}}
  }

  $('askForm').addEventListener('submit',e=>{
    e.preventDefault();
    const question=$('question').value.trim();
    if(!question||pending||!state?.configured)return;
    if(retry?.question!==question)retry={question,id:crypto.randomUUID(),lang:zh()?'zh-CN':'en'};
    return change('ask',retry);
  });
  $('question').addEventListener('keydown',e=>{
    if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();$('askForm').requestSubmit();}
  });
  $('clearChat').onclick=()=>{
    if(window.confirm(t('Clear the last 12 exchanges? Memories stay in Insights.','清除最近 12 轮对话？洞察中的记忆会保留。')))change('clearChat');
  };
  window.addEventListener('tf-language-change',render);
  return {load,show,clear(){
    ++epoch;state=null;pending=false;retry=null;sending=null;show('Chat');
    for(const id of ['thread','savedNotes','chatNotice','chatState','chatBudget','chatHelp'])$(id).replaceChildren();
    $('question').value='';
    $('memory').open=false;
    $('tabRisk').classList.toggle('attention',false);
    controls();
  }};
}
