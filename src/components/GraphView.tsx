import { useEffect, useMemo, useRef, useState, type PointerEvent, type WheelEvent } from 'react';
import './GraphView.css';
import Graph3D from './Graph3D';

export type GraphFolder = { path: string; name: string };
export type GraphNote = { id: string; title: string; content: string; folder: string };
export type Edge = { source: string; target: string; kind: 'wiki' | 'folder' | 'content' | 'hierarchy'; weight: number };
export type Node = { id: string; title: string; folder: string; x: number; y: number; degree: number; kind: 'note' | 'folder' };
const W = 1100, H = 720;
const wikiPattern = /\[\[([^\]]+)\]\]/g;
const tokenize = (text: string) => new Set((text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) || []).filter(w => !STOP.has(w)));
const STOP = new Set(['this','that','with','from','have','your','about','there','their','which','would','could','should','into','when','where','what','then','than','these','those','also','note','notes','https','http','www','markdown','true','false','const','function','return','import','export']);
const clean = (s: string) => s.trim().replace(/\.md$/i, '').toLocaleLowerCase();
function hash(s: string) { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; }
function color(folder: string) { const palette = ['#8b9cf7','#f0a77a','#72cbb5','#d49bea','#f3c969','#8fbee8','#e991ad']; return palette[hash(folder || 'root') % palette.length]; }
function graphData(notes: GraphNote[], folders: GraphFolder[], autoFolder: boolean, autoContent: boolean): {nodes: Node[]; edges: Edge[]} {
  const folderPaths = new Set(folders.map(f => f.path));
  for (const n of notes) { const segments=n.folder.split('/').filter(Boolean); for(let i=1;i<=segments.length;i++) folderPaths.add(segments.slice(0,i).join('/')); }
  for (const path of [...folderPaths]) { const parts=path.split('/'); for(let i=1;i<parts.length;i++) folderPaths.add(parts.slice(0,i).join('/')); }
  const folderId=(path:string)=>`__graph_folder__:${path}`;
  const byId = new Map<string, unknown>(notes.map(n => [n.id, n]));
  for(const path of folderPaths) byId.set(folderId(path),path);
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
  // Folder hierarchy is structural, independent of inferred same-folder links.
  for(const path of folderPaths){
    const parent=path.includes('/')?path.slice(0,path.lastIndexOf('/')):'';
    if(parent && folderPaths.has(parent)) add(folderId(parent),folderId(path),'hierarchy',1);
  }
  for(const n of notes) if(n.folder && folderPaths.has(n.folder)) add(folderId(n.folder),n.id,'hierarchy',1);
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
  const allEntries = [
    ...notes.map(n=>({id:n.id,title:n.title||'Untitled Note',folder:n.folder,kind:'note' as const})),
    ...[...folderPaths].sort().map(path=>({id:folderId(path),title:folders.find(f=>f.path===path)?.name||path.split('/').pop()||path,folder:path,kind:'folder' as const}))
  ];
  const nodes = allEntries.map((n,i)=>{
    const angle=i*2.399963229728653, radius=32+Math.sqrt(i/Math.max(1,allEntries.length))*Math.min(W,H)*.37;
    return {id:n.id,title:n.title,folder:n.folder,kind:n.kind,x:W/2+Math.cos(angle)*radius,y:H/2+Math.sin(angle)*radius,degree:degree.get(n.id)||0};
  });
  return {nodes,edges};
}

type Physics = { center: number; repel: number; link: number; distance: number };
const DEFAULT_PHYSICS: Physics = {center:35,repel:55,link:45,distance:105};
const STORAGE_KEY = 'note-graph-physics-v1';
function loadPhysics(): Physics {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    const result = {...DEFAULT_PHYSICS};
    for (const key of Object.keys(result) as (keyof Physics)[]) {
      if (typeof saved[key] === 'number' && Number.isFinite(saved[key])) {
        const max = key === 'distance' ? 250 : 100;
        result[key] = Math.max(key === 'distance' ? 30 : 0, Math.min(max, saved[key]));
      }
    }
    return result;
  } catch { return {...DEFAULT_PHYSICS}; }
}

export default function GraphView({notes,folders,selectedId,onOpenNote}:{notes:GraphNote[];folders:GraphFolder[];selectedId:string|null;onOpenNote:(id:string)=>void}) {
  const [physics,setPhysics]=useState<Physics>(loadPhysics);
  const [dimension,setDimension]=useState<'2d'|'3d'>(()=>{try{return localStorage.getItem('notes-graph-dimension')==='3d'?'3d':'2d'}catch{return '2d'}});
  const [physicsOpen,setPhysicsOpen]=useState(false);
  const [reset3D,setReset3D]=useState(0);
  const [fit3D,setFit3D]=useState(0);
  const [layout,setLayout]=useState<Record<string,{x:number;y:number}>>({});
  const motion=useRef(new Map<string,{x:number;y:number;vx:number;vy:number}>());
  const dragged=useRef<string|null>(null);
  const [scope,setScope]=useState<'global'|'local'>('global');
  const [search,setSearch]=useState('');
  const [autoFolder,setAutoFolder]=useState(true);
  const [autoContent,setAutoContent]=useState(true);
  const [showOrphans,setShowOrphans]=useState(true);
  const [transform,setTransform]=useState({x:0,y:0,k:1});
  const pointer=useRef<{id:number;type:'pan'|'node';node?:string;x:number;y:number;startX:number;startY:number;moved:boolean}|null>(null);
  const svg=useRef<SVGSVGElement>(null);
  const data=useMemo(()=>graphData(notes,folders,autoFolder,autoContent),[notes,folders,autoFolder,autoContent]);
  const visible=useMemo(()=>{
    const local=new Set<string>();if(selectedId){local.add(selectedId);for(const e of data.edges) if(e.source===selectedId||e.target===selectedId){local.add(e.source);local.add(e.target);}}
    const nodes=data.nodes.filter(n=>(scope==='global'||local.has(n.id))&&(showOrphans||n.degree>0));
    const ids=new Set(nodes.map(n=>n.id));return {nodes,edges:data.edges.filter(e=>ids.has(e.source)&&ids.has(e.target))};
  },[data,scope,selectedId,showOrphans]);
  const [graphFullscreen, setGraphFullscreen] = useState(false);
  useEffect(() => {
    if (!graphFullscreen) return;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setGraphFullscreen(false);
    };
    document.addEventListener('keydown', onEscape);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onEscape);
      document.body.style.overflow = previousOverflow;
    };
  }, [graphFullscreen]);
  useEffect(()=>{try{localStorage.setItem('notes-graph-dimension',dimension)}catch{/* storage unavailable */}},[dimension]);
  useEffect(()=>{try {localStorage.setItem(STORAGE_KEY,JSON.stringify(physics));} catch { /* storage unavailable */ }},[physics]);
  useEffect(()=>{
    const alive=new Set(data.nodes.map(n=>n.id));
    for (const id of motion.current.keys()) if(!alive.has(id)) motion.current.delete(id);
    for (const n of data.nodes) if(!motion.current.has(n.id)) motion.current.set(n.id,{x:n.x,y:n.y,vx:0,vy:0});
  },[data]);
  useEffect(()=>{
    if(dimension==='3d') return;
    let frame=0; let last=0;
    const tick=(time:number)=>{
      if(time-last>=25){
        last=time;
        const nodes=visible.nodes, edges=visible.edges, state=motion.current;
        const force=new Map(nodes.map(n=>[n.id,{x:0,y:0}]));
        const center=physics.center*.000055, repel=physics.repel*9, spring=physics.link*.00022;
        for(let i=0;i<nodes.length;i++){
          const a=state.get(nodes[i].id);if(!a)continue;
          const fa=force.get(nodes[i].id)!;
          fa.x+=(W/2-a.x)*center;fa.y+=(H/2-a.y)*center;
          for(let j=i+1;j<nodes.length;j++){
            const b=state.get(nodes[j].id);if(!b)continue;
            const fb=force.get(nodes[j].id)!;
            const dx=a.x-b.x,dy=a.y-b.y,d2=Math.max(100,dx*dx+dy*dy);
            const f=repel/d2;
            fa.x+=dx*f;fa.y+=dy*f;fb.x-=dx*f;fb.y-=dy*f;
          }
        }
        for(const e of edges){
          const a=state.get(e.source),b=state.get(e.target);if(!a||!b)continue;
          const dx=b.x-a.x,dy=b.y-a.y,d=Math.max(1,Math.hypot(dx,dy));
          const target=physics.distance*(e.kind==='wiki'?1:1.3);
          const f=(d-target)*spring*(e.kind==='wiki'?1.4:.7);
          const fx=dx/d*f,fy=dy/d*f;
          force.get(e.source)!.x+=fx;force.get(e.source)!.y+=fy;
          force.get(e.target)!.x-=fx;force.get(e.target)!.y-=fy;
        }
        const next:Record<string,{x:number;y:number}>={};
        for(const n of nodes){const p=state.get(n.id);if(!p)continue;
          if(dragged.current!==n.id){const f=force.get(n.id)!;
            p.vx=Math.max(-10,Math.min(10,(p.vx+f.x)*.86));
            p.vy=Math.max(-10,Math.min(10,(p.vy+f.y)*.86));
            p.x+=p.vx;p.y+=p.vy;
          }
          next[n.id]={x:p.x,y:p.y};
        }
        setLayout(next);
      }
      frame=requestAnimationFrame(tick);
    };
    frame=requestAnimationFrame(tick);
    return ()=>cancelAnimationFrame(frame);
  },[visible,physics,dimension]);
  const positions=new Map(visible.nodes.map(n=>[n.id,layout[n.id]||{x:n.x,y:n.y}]));
  const match=search.trim().toLocaleLowerCase();
  const isMatch=(n:Node)=>!match||`${n.title} ${n.folder}`.toLocaleLowerCase().includes(match);
  function down(e:PointerEvent<SVGElement>,id?:string){if(e.button!==0)return;e.preventDefault();e.stopPropagation();(e.currentTarget as Element).setPointerCapture(e.pointerId);if(id)dragged.current=id;pointer.current={id:e.pointerId,type:id?'node':'pan',node:id,x:e.clientX,y:e.clientY,startX:e.clientX,startY:e.clientY,moved:false};}
  function move(e:PointerEvent<SVGElement>){const p=pointer.current;if(!p||p.id!==e.pointerId)return;const dx=e.clientX-p.x,dy=e.clientY-p.y;p.x=e.clientX;p.y=e.clientY;if(Math.hypot(e.clientX-p.startX,e.clientY-p.startY)>4)p.moved=true;
    const rect=svg.current?.getBoundingClientRect();if(!rect)return;
    if(p.type==='pan')setTransform(t=>({...t,x:t.x+dx*W/rect.width,y:t.y+dy*H/rect.height}));
    else if(p.node){const n=motion.current.get(p.node);if(n){n.x+=dx*W/rect.width/transform.k;n.y+=dy*H/rect.height/transform.k;n.vx=0;n.vy=0;}}
  }
  function up(e:PointerEvent<SVGElement>){const p=pointer.current;if(!p||p.id!==e.pointerId)return;if(p.node&&!p.moved && !p.node.startsWith('__graph_folder__:'))onOpenNote(p.node);pointer.current=null;dragged.current=null;}
  function fitToGraph() {
    if (dimension === '3d') { setFit3D(v => v + 1); return; }
    const pts = [...positions.values()];
    if (!pts.length) return;
    const minX = Math.min(...pts.map(p => p.x)), maxX = Math.max(...pts.map(p => p.x));
    const minY = Math.min(...pts.map(p => p.y)), maxY = Math.max(...pts.map(p => p.y));
    const k = Math.max(.001, Math.min(4, .84 * Math.min(W / Math.max(1,maxX-minX), H / Math.max(1,maxY-minY))));
    const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
    setTransform({ k, x: k * (W/2-cx), y: k * (H/2-cy) });
  }
  function wheel(e:WheelEvent<SVGSVGElement>){e.preventDefault();const k=Math.max(.001,Math.min(4,transform.k*Math.exp(-e.deltaY*.001)));setTransform(t=>({...t,k}));}
  return <section className="graph-view">
    <header className="graph-header"><div><h1>Knowledge Graph</h1><p>{notes.length} notes · {data.nodes.filter(n=>n.kind==='folder').length} folders · {data.edges.filter(e=>e.kind==='wiki').length} wiki links · {data.edges.filter(e=>e.kind!=='wiki').length} inferred connections</p></div>
      <div className="graph-actions"><div className="graph-dimension-toggle" role="group" aria-label="Graph dimension"><button type="button" aria-pressed={dimension==='2d'} className={dimension==='2d'?'active':''} onClick={()=>setDimension('2d')}>2D</button><button type="button" aria-pressed={dimension==='3d'} className={dimension==='3d'?'active':''} onClick={()=>setDimension('3d')}>3D</button></div><button onClick={()=>setScope('global')} className={scope==='global'?'active':''}>Global</button><button onClick={()=>setScope('local')} className={scope==='local'?'active':''} disabled={!selectedId}>Local</button><button onClick={()=>{setTransform({x:0,y:0,k:1});motion.current=new Map(data.nodes.map(n=>[n.id,{x:n.x,y:n.y,vx:0,vy:0}]));setLayout({});setReset3D(v=>v+1);}}>Reset view</button><button type="button" onClick={fitToGraph} title="Fit all visible nodes into the graph">Fit to graph</button><button onClick={()=>setPhysicsOpen(v=>!v)} aria-expanded={physicsOpen}>Physics {physicsOpen?"▴":"▾"}</button></div></header>
    <div className="graph-controls"><input aria-label="Search graph notes" placeholder="Search nodes..." value={search} onChange={e=>setSearch(e.target.value)}/><label><input type="checkbox" checked={autoFolder} onChange={e=>setAutoFolder(e.target.checked)}/> Same folder</label><label><input type="checkbox" checked={autoContent} onChange={e=>setAutoContent(e.target.checked)}/> Similar content</label><label><input type="checkbox" checked={showOrphans} onChange={e=>setShowOrphans(e.target.checked)}/> Unconnected</label></div>
    <div className={`graph-stage ${graphFullscreen ? 'graph-stage-fullscreen' : ''}`}>
      <div className="graph-top-hover-zone" aria-hidden="true" />
    {physicsOpen && <div className="graph-physics-panel graph-physics-overlay" aria-label="Graph physics settings">
      {(Object.keys(DEFAULT_PHYSICS) as (keyof Physics)[]).map(key=><label className="graph-physics-control" key={key}>
        <span>{({center:'Center Force',repel:'Repel Force',link:'Link Force',distance:'Link Distance'} as Record<keyof Physics,string>)[key]} <output>{physics[key]}</output></span>
        <input type="range" min={key==='distance'?30:0} max={key==='distance'?250:100} step="1" value={physics[key]} onChange={e=>setPhysics(p=>({...p,[key]:Number(e.target.value)}))}/>
      </label>)}
      <button type="button" onClick={()=>setPhysics({...DEFAULT_PHYSICS})}>Reset physics</button>
      <small>Changes apply live and are saved on this device.</small>
    </div>}

      {graphFullscreen && <button type="button" className="graph-fullscreen-physics-toggle" onClick={() => setPhysicsOpen(value => !value)} aria-expanded={physicsOpen}>Physics {physicsOpen ? '▴' : '▾'}</button>}
      <div className="graph-corner-hit" aria-hidden="true" />
      <button
        type="button"
        className="graph-fullscreen-button"
        aria-label={graphFullscreen ? 'Exit graph fullscreen' : 'Expand graph to fullscreen'}
        title={graphFullscreen ? 'Exit fullscreen (Esc)' : 'Fullscreen graph'}
        onClick={() => setGraphFullscreen(value => !value)}
      >
        {graphFullscreen ? '⤢ Exit fullscreen' : '⛶ Fullscreen'}
      </button>
    {dimension==='3d' ? <Graph3D nodes={visible.nodes} edges={visible.edges} selectedId={selectedId} onOpenNote={onOpenNote} search={search} physics={physics} resetKey={reset3D} fitKey={fit3D}/> : <div className="graph-canvas"><svg ref={svg} viewBox={`0 0 ${W} ${H}`} onWheel={wheel} onPointerDown={e=>down(e)} onPointerMove={move} onPointerUp={up} onPointerCancel={up} aria-label="Interactive notes network">
      <g transform={`translate(${W/2+transform.x} ${H/2+transform.y}) scale(${transform.k}) translate(${-W/2} ${-H/2})`}>
        {visible.edges.map((e,i)=>{const a=positions.get(e.source)!,b=positions.get(e.target)!;return <line key={`${e.kind}-${i}`} x1={a.x} y1={a.y} x2={b.x} y2={b.y} className={`graph-edge graph-edge-${e.kind}`}/>;})}
        {visible.nodes.map(n=>{const p=positions.get(n.id)!;const selected=n.id===selectedId;const faded=!isMatch(n);return <g key={n.id} className={`graph-node ${n.kind==='folder'?'graph-folder-node':''} ${selected?'selected':''} ${faded?'dimmed':''}`} transform={`translate(${p.x} ${p.y})`} onPointerDown={e=>down(e,n.id)} style={{cursor:'grab'}}>{n.kind==='folder' ? <rect x={-10} y={-9} width={20} height={18} rx={4} fill="#e2ad4e" stroke="#ffe0a2" strokeWidth={1.5}/> : <circle r={Math.min(14,5+Math.sqrt(n.degree)*2.2)} fill={color(n.folder)}/>}<text y={-15} textAnchor="middle">{n.title.length>26?n.title.slice(0,25)+'…':n.title}</text><title>{n.title}{n.folder?` — ${n.folder}`:''}</title></g>;})}
      </g></svg>{!visible.nodes.length&&<div className="graph-empty">No notes to display in this view.</div>}</div>}
    </div>
    <footer className="graph-footer"><span><i className="graph-legend-wiki"/> Wiki links</span><span><i className="graph-legend-folder"/> Same folder</span><span>▣ Folder hierarchy</span><span><i className="graph-legend-content"/> Similar content</span><span>{dimension==='3d'?'Drag to orbit · Scroll to zoom · Click a note to open':'Drag nodes · Scroll to zoom · Drag background to pan · Click to open'}</span></footer>
  </section>;
}