// Local UI conventions for the analysis tools. No owner or wallet input is sent.
export const zh=()=>window.TFI18n?.getLanguage()==='zh-CN'||document.documentElement.lang==='zh-CN';
export const t=(en,cn)=>zh()?cn:en;
export const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const money=n=>Number.isFinite(n)?n.toLocaleString('en-US',{style:'currency',currency:'USD',maximumFractionDigits:n&&Math.abs(n)<.01?6:2}):'—';
export const num=(n,dp=4)=>Number.isFinite(n)?n.toLocaleString('en-US',{maximumFractionDigits:dp}):'—';
export const pct=v=>Number.isFinite(v)?num(v*100,2)+'%':'—';
export const stamp=ts=>Number.isFinite(ts)?new Date(ts*1000).toLocaleString(zh()?'zh-CN':'en-GB',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23',timeZone:'Asia/Kuala_Lumpur'})+' MYT':'—';
export const signed=v=>Number.isFinite(v)?'<span class="'+(v>0?'pl-up':v<0?'pl-down':'')+'">'+(v>0?'+':'')+money(v)+'</span>':'—';
export const line=(label,value)=>'<div class="pl-line"><span>'+label+'</span><b>'+value+'</b></div>';
export const note=copy=>'<p class="pl-note">'+copy+'</p>';
export const field=(name,label,value='',min=0,step='any')=>'<label class="pl-field">'+label+
  '<input name="'+name+'" inputmode="decimal" type="number" step="'+step+'"'+(min===null?'':' min="'+min+'"')+' value="'+esc(value)+'"></label>';
export const input=(el,name)=>el.querySelector('[name="'+name+'"]')?.valueAsNumber;
export function load(name){
  try{const v=JSON.parse(localStorage.getItem('tf_planner_'+name)||'{}');return v&&typeof v==='object'&&!Array.isArray(v)?v:{};}catch{return {};}
}
export function save(name,values){
  try{localStorage.setItem('tf_planner_'+name,JSON.stringify(values));return true;}catch{return false;}
}
export const action=(key,label)=>'<button type="button" class="pl-btn" data-action="'+key+'">'+label+'</button>';
export const title=copy=>'<h3 class="pl-title">'+copy+'</h3>';
export const option=(key,copy)=>'<option value="'+esc(key)+'">'+esc(copy)+'</option>';
export const pick=(name,label,options)=>'<label class="pl-field">'+label+'<select name="'+name+'">'+options+'</select></label>';
export const periods=hours=>hours===168?'7D':hours+'H';
export const langText=(en,cn)=>'<span data-i18n-skip><span class="pl-en">'+en+'</span><span class="pl-zh">'+cn+'</span></span>';
