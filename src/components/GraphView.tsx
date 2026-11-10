import { useMemo, useRef, useState, type PointerEvent, type WheelEvent } from 'react';
import './GraphView.css';

export type GraphNote = { id: string; title: string; content: string; folder: string };
type Edge = { source: string; target: string; kind: 'wiki' | 'folder' | 'content'; weight: number };
type Node = { id: string; title: string; folder: string; x: number; y: number; degree: number };
const W = 1100, H = 720;
const wikiPattern = /\[\[([^\]]+)\]\]/g;
const tokenize = (text: string) => new Set((text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) || []).filter(w => !STOP.has(w)));
const STOP = new Set(['this','that','with','from','have','your','about','there','their','which','would','could','should','into','when','where','what','then','than','these','those','also','note','notes','https','http','www','markdown','true','false','const','function','return','import','export']);
const clean = (s: string) => s.trim().replace(/\.md$/i, '').toLocaleLowerCase();
function hash(s: string) { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; }
function color(folder: string) { const palette = ['#8b9cf7','#f0a77a','#72cbb5','#d49bea','#f3c969','#8fbee8','#e991ad']; return palette[hash(folder || 'root') % palette.length]; }
function graphData(notes: GraphNote[], autoFolder: boolean, autoContent: boolean): {nodes: Node[]; edges: Edge[]} {
  const byId = new Map(notes.map(n => [n.id, n]));
  const byName = new Map<string, string[]>();
  for (const n of notes) { const key = clean(n.title); byName.set(key, [...(byName.get(key) || []), n.id]); }
  const edges: Edge[] = []; const seen = new Set<string>();
  function add(a: string, b: string, kind: Edge['kind'], weight: number) {
    if (a === b || !byId.has(a) || !byId.has(b)) return;
    const pair = [a,b].sort().join('\u0000');
    const key = kind + pair;
    if (!seen.has(key)) { seen.add(key); edges.push({source:a,target:b,kind,weight}); }
  }
  for (const n of notes) {
    for (const m of n.content.matchAll(wikiPattern)) {
      const raw = m[1].split('|')[0].split('#')[0].trim();
      const exact = byName.get(clean(raw)) || [];
      const pathMatch = notes.filter(candidate => clean(`${candidate.folder}/${candidate.title}`) === clean(raw));
      const targets = raw.includes('/') && pathMatch.length ? pathMatch.map(x=>x.id) : exact;
      for (const id of targets) add(n.id, id, 'wiki', 1);
    }
  }
  // Cap inferred edges to keep large vaults usable and preserve the prominence of explicit links.
  const inferredCounts = new Map<string, number>();
  const autoAdd = (a: string,b: string,kind: Edge['kind'],weight: number) => {
    if ((inferredCounts.get(a)||0)>=6 || (inferredCounts.get(b)||0)>=6) return;
    add(a,b,kind,weight); inferredCounts.set(a,(inferredCounts.get(a)||0)+1); inferredCounts.set(b,(inferredCounts.get(b)||0)+1);
  };
  if (autoFolder) {
    const groups = new Map<string, GraphNote[]>();
    for (const n of notes) if (n.folder) groups.set(n.folder,[...(groups.get(n.folder)||[]),n]);
    for (const group of groups.values()) for(let i=0;i<group.length;i++) for(let j=i+1;j<Math.min(group.length,i+7);j++) autoAdd(group[i].id,group[j].id,'folder',0.35);
  }
  if (autoContent) {
    const terms = notes.map(n=>tokenize(`${n.title} ${n.content.slice(0,4000)}`));
    for(let i=0;i<notes.length;i++) for(let j=i+1;j<notes.length;j++) {
      const a=terms[i],b=terms[j]; if(!a.size||!b.size) continue;
      let common=0; for(const t of a) if(b.has(t)) common++;
      const similarity=common/Math.sqrt(a.size*b.size);
      if(common>=3 && similarity>=0.22) autoAdd(notes[i].id,notes[j].id,'content',similarity);
    }
  }
  const degree = new Map<string,number>();
  for(const e of edges){degree.set(e.source,(degree.get(e.source)||0)+1);degree.set(e.target,(degree.get(e.target)||0)+1);}
  const nodes = notes.map((n,i)=>{
    const angle=i*2.399963229728653, radius=32+Math.sqrt(i/Math.max(1,notes.length))*Math.min(W,H)*.37;
    return {id:n.id,title:n.title||'Untitled Note',folder:n.folder,x:W/2+Math.cos(angle)*radius,y:H/2+Math.sin(angle)*radius,degree:degree.get(n.id)||0};
  });
  // Deterministic, lightweight force layout. No backend or network requests.
  const positions = new Map(nodes.map(n=>[n.id,n]));
  for(let step=0;step<Math.min(110, 30+notes.length);step++) {
    const delta=new Map(nodes.map(n=>[n.id,{x:0,y:0}]));
    for(let i=0;i<nodes.length;i++) for(let j=i+1;j<nodes.length;j++) {
      const a=nodes[i],b=nodes[j],dx=a.x-b.x,dy=a.y-b.y,d2=Math.max(80,dx*dx+dy*dy),f=11000/d2;
      delta.get(a.id)!.x+=dx*f/Math.sqrt(d2);delta.get(a.id)!.y+=dy*f/Math.sqrt(d2);
      delta.get(b.id)!.x-=dx*f/Math.sqrt(d2);delta.get(b.id)!.y-=dy*f/Math.sqrt(d2);
    }
    for(const e of edges) {
      const a=positions.get(e.source)!,b=positions.get(e.target)!;const dx=b.x-a.x,dy=b.y-a.y,d=Math.max(1,Math.hypot(dx,dy));
      const f=(d-(e.kind==='wiki'?105:155))*.008;
      delta.get(a.id)!.x+=dx/d*f;delta.get(a.id)!.y+=dy/d*f;
      delta.get(b.id)!.x-=dx/d*f;delta.get(b.id)!.y-=dy/d*f;
    }
    for(const n of nodes){const d=delta.get(n.id)!;n.x+=Math.max(-8,Math.min(8,d.x+(W/2-n.x)*.001));n.y+=Math.max(-8,Math.min(8,d.y+(H/2-n.y)*.001));}
  }
  return {nodes,edges};
}
export default function GraphView({notes,selectedId,onOpenNote}:{notes:GraphNote[];selectedId:string|null;onOpenNote:(id:string)=>void}) {
  const [scope,setScope]=useState<'global'|'local'>('global');
  const [search,setSearch]=useState('');
  const [autoFolder,setAutoFolder]=useState(true);
  const [autoContent,setAutoContent]=useState(true);
  const [showOrphans,setShowOrphans]=useState(true);
  const [transform,setTransform]=useState({x:0,y:0,k:1});
  const [offsets,setOffsets]=useState<Record<string,{x:number;y:number}>>({});
  const pointer=useRef<{id:number;type:'pan'|'node';node?:string;x:number;y:number;startX:number;startY:number;moved:boolean}|null>(null);
  const svg=useRef<SVGSVGElement>(null);
  const data=useMemo(()=>graphData(notes,autoFolder,autoContent),[notes,autoFolder,autoContent]);
  const visible=useMemo(()=>{
    const local=new Set<string>();if(selectedId){local.add(selectedId);for(const e of data.edges) if(e.source===selectedId||e.target===selectedId){local.add(e.source);local.add(e.target);}}
    const nodes=data.nodes.filter(n=>(scope==='global'||local.has(n.id))&&(showOrphans||n.degree>0));
    const ids=new Set(nodes.map(n=>n.id));return {nodes,edges:data.edges.filter(e=>ids.has(e.source)&&ids.has(e.target))};
  },[data,scope,selectedId,showOrphans]);
  const positions=new Map(visible.nodes.map(n=>[n.id,{x:n.x+(offsets[n.id]?.x||0),y:n.y+(offsets[n.id]?.y||0)}]));
  const match=search.trim().toLocaleLowerCase();
  const isMatch=(n:Node)=>!match||`${n.title} ${n.folder}`.toLocaleLowerCase().includes(match);
  function down(e:PointerEvent<SVGElement>,id?:string){if(e.button!==0)return;e.stopPropagation();(e.currentTarget as Element).setPointerCapture(e.pointerId);pointer.current={id:e.pointerId,type:id?'node':'pan',node:id,x:e.clientX,y:e.clientY,startX:e.clientX,startY:e.clientY,moved:false};}
  function move(e:PointerEvent<SVGElement>){const p=pointer.current;if(!p||p.id!==e.pointerId)return;const dx=e.clientX-p.x,dy=e.clientY-p.y;p.x=e.clientX;p.y=e.clientY;if(Math.hypot(e.clientX-p.startX,e.clientY-p.startY)>4)p.moved=true;
    const rect=svg.current?.getBoundingClientRect();if(!rect)return;
    if(p.type==='pan')setTransform(t=>({...t,x:t.x+dx*W/rect.width,y:t.y+dy*H/rect.height}));
    else if(p.node)setOffsets(o=>({...o,[p.node]:{x:(o[p.node]?.x||0)+dx*W/rect.width/transform.k,y:(o[p.node]?.y||0)+dy*H/rect.height/transform.k}}));
  }
  function up(e:PointerEvent<SVGElement>){const p=pointer.current;if(!p||p.id!==e.pointerId)return;if(p.node&&!p.moved)onOpenNote(p.node);pointer.current=null;}
  function wheel(e:WheelEvent<SVGSVGElement>){e.preventDefault();const k=Math.max(.25,Math.min(4,transform.k*Math.exp(-e.deltaY*.001)));setTransform(t=>({...t,k}));}
  return <section className="graph-view">
    <header className="graph-header"><div><h1>Knowledge Graph</h1><p>{notes.length} notes · {data.edges.filter(e=>e.kind==='wiki').length} wiki links · {data.edges.filter(e=>e.kind!=='wiki').length} inferred connections</p></div>
      <div className="graph-actions"><button onClick={()=>setScope('global')} className={scope==='global'?'active':''}>Global</button><button onClick={()=>setScope('local')} className={scope==='local'?'active':''} disabled={!selectedId}>Local</button><button onClick={()=>{setTransform({x:0,y:0,k:1});setOffsets({});}}>Reset view</button></div></header>
    <div className="graph-controls"><input aria-label="Search graph notes" placeholder="Search nodes..." value={search} onChange={e=>setSearch(e.target.value)}/><label><input type="checkbox" checked={autoFolder} onChange={e=>setAutoFolder(e.target.checked)}/> Same folder</label><label><input type="checkbox" checked={autoContent} onChange={e=>setAutoContent(e.target.checked)}/> Similar content</label><label><input type="checkbox" checked={showOrphans} onChange={e=>setShowOrphans(e.target.checked)}/> Unconnected</label></div>
    <div className="graph-canvas"><svg ref={svg} viewBox={`0 0 ${W} ${H}`} onWheel={wheel} onPointerDown={e=>down(e)} onPointerMove={move} onPointerUp={up} onPointerCancel={up} aria-label="Interactive notes network">
      <g transform={`translate(${W/2+transform.x} ${H/2+transform.y}) scale(${transform.k}) translate(${-W/2} ${-H/2})`}>
        {visible.edges.map((e,i)=>{const a=positions.get(e.source)!,b=positions.get(e.target)!;return <line key={`${e.kind}-${i}`} x1={a.x} y1={a.y} x2={b.x} y2={b.y} className={`graph-edge graph-edge-${e.kind}`}/>;})}
        {visible.nodes.map(n=>{const p=positions.get(n.id)!;const selected=n.id===selectedId;const faded=!isMatch(n);return <g key={n.id} className={`graph-node ${selected?'selected':''} ${faded?'dimmed':''}`} transform={`translate(${p.x} ${p.y})`} onPointerDown={e=>down(e,n.id)} style={{cursor:'grab'}}><circle r={Math.min(14,5+Math.sqrt(n.degree)*2.2)} fill={color(n.folder)}/><text y={-15} textAnchor="middle">{n.title.length>26?n.title.slice(0,25)+'…':n.title}</text><title>{n.title}{n.folder?` — ${n.folder}`:''}</title></g>;})}
      </g></svg>{!visible.nodes.length&&<div className="graph-empty">No notes to display in this view.</div>}</div>
    <footer className="graph-footer"><span><i className="graph-legend-wiki"/> Wiki links</span><span><i className="graph-legend-folder"/> Same folder</span><span><i className="graph-legend-content"/> Similar content</span><span>Drag nodes · Scroll to zoom · Drag background to pan · Click to open</span></footer>
  </section>;
}
