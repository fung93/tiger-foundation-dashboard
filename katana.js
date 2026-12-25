/* Keep native anchors, keyboard navigation and browser history. Slow readings
   above a bookmarked section can change its position during the initial load. */
const bar=document.querySelector('.katana-bar');
const links=[...bar.querySelectorAll('a')];
const sections=links.map(a=>document.getElementById(a.hash.slice(1)));
let target=null,current=0;
function highlight(){
  const top=bar.getBoundingClientRect().bottom+40;
  let next=0;
  sections.forEach((section,i)=>{if(section.getBoundingClientRect().top<=top)next=i;});
  if(window.scrollY>0&&window.innerHeight+window.scrollY>=document.documentElement.scrollHeight-2)next=sections.length-1;
  if(next===current)return;
  links[current].removeAttribute('aria-current');
  links[next].setAttribute('aria-current','location');
  current=next;
}
function followLink(){
  target=sections.find(section=>location.hash==='#'+section.id);
  target?.scrollIntoView({block:'start'});
  highlight();
}
function release(){target=null;}
for(const event of ['pointerdown','touchstart','wheel','keydown'])window.addEventListener(event,release,{passive:true});
window.addEventListener('hashchange',followLink);
window.addEventListener('scroll',highlight,{passive:true});
const observer=new ResizeObserver(()=>{
  target?.scrollIntoView({block:'start'});
  highlight();
});
for(const section of sections)observer.observe(section);
followLink();
