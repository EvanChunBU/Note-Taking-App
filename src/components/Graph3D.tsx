import { useEffect, useMemo, useRef, useState, type PointerEvent, type WheelEvent, type MouseEvent } from 'react';
import type { Edge, Node } from './GraphView';

type Physics = { center: number; repel: number; link: number; distance: number };
type Point = { x: number; y: number; z: number; vx: number; vy: number; vz: number };
type Camera = { yaw: number; pitch: number; zoom: number };
const W = 1100, H = 720;
const folderPrefix = '__graph_folder__:';
const palette = ['#8b9cf7','#f0a77a','#72cbb5','#d49bea','#f3c969','#8fbee8','#e991ad'];
function hash(s: string) { let h=2166136261; for(const c of s) h=Math.imul(h^c.charCodeAt(0),16777619); return h>>>0; }
function nodeColor(folder: string) { return palette[hash(folder||'root')%palette.length]; }
function seed(n: Node): Point {
  const h=hash(n.id), theta=(h%6283)/1000, phi=((Math.floor(h/6283)%1000)/1000-.5)*Math.PI;
  const r=85+(h%190);
  return {x:Math.cos(theta)*Math.cos(phi)*r,y:Math.sin(phi)*r,z:Math.sin(theta)*Math.cos(phi)*r,vx:0,vy:0,vz:0};
}
export default function Graph3D({nodes,edges,selectedId,onOpenNote,search,physics,resetKey,fitKey}:{
  nodes:Node[]; edges:Edge[]; selectedId:string|null; onOpenNote:(id:string)=>void;
  search:string; physics:Physics; resetKey:number; fitKey:number;
}) {
  const [camera,setCamera]=useState<Camera>({yaw:-.42,pitch:.25,zoom:1});
  const [positions,setPositions]=useState<Record<string,{x:number;y:number;z:number}>>({});
  const points=useRef(new Map<string,Point>());
  const pointer=useRef<{id:number;x:number;y:number;startX:number;startY:number;moved:boolean}|null>(null);
  const movedRecently=useRef(false);
  const svg=useRef<SVGSVGElement>(null);
  const activeIds=useMemo(()=>new Set(nodes.map(n=>n.id)),[nodes]);
  useEffect(()=>{
    const existing=points.current;
    for(const id of existing.keys()) if(!activeIds.has(id)) existing.delete(id);
    for(const n of nodes) if(!existing.has(n.id)) existing.set(n.id,seed(n));
  },[nodes,activeIds]);
  useEffect(()=>{
    points.current=new Map(nodes.map(n=>[n.id,seed(n)]));
    setPositions({});setCamera({yaw:-.42,pitch:.25,zoom:1});
  // Reset only when requested; the nodes list is intentionally not a dependency.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[resetKey]);
  useEffect(()=>{
    let frame=0, last=0, running=true;
    const tick=(now:number)=>{
      if(!running)return;
      if(now-last>=33){
        last=now;
        const state=points.current;
        const force=new Map(nodes.map(n=>[n.id,{x:0,y:0,z:0}]));
        const center=physics.center*.000075, repel=physics.repel*16, spring=physics.link*.00020;
        for(let i=0;i<nodes.length;i++){
          const a=state.get(nodes[i].id);if(!a)continue;
          const fa=force.get(nodes[i].id)!;
          fa.x-=a.x*center;fa.y-=a.y*center;fa.z-=a.z*center;
          for(let j=i+1;j<nodes.length;j++){
            const b=state.get(nodes[j].id);if(!b)continue;
            const fb=force.get(nodes[j].id)!;
            const dx=a.x-b.x,dy=a.y-b.y,dz=a.z-b.z;
            const d2=Math.max(250,dx*dx+dy*dy+dz*dz),f=repel/d2;
            fa.x+=dx*f;fa.y+=dy*f;fa.z+=dz*f;
            fb.x-=dx*f;fb.y-=dy*f;fb.z-=dz*f;
          }
        }
        for(const e of edges){
          const a=state.get(e.source),b=state.get(e.target);if(!a||!b)continue;
          const dx=b.x-a.x,dy=b.y-a.y,dz=b.z-a.z;
          const d=Math.max(1,Math.hypot(dx,dy,dz));
          const target=physics.distance*(e.kind==='wiki'?1:1.3);
          const f=(d-target)*spring*(e.kind==='wiki'?1.4:.7);
          const fx=dx/d*f,fy=dy/d*f,fz=dz/d*f;
          const fa=force.get(e.source)!,fb=force.get(e.target)!;
          fa.x+=fx;fa.y+=fy;fa.z+=fz;
          fb.x-=fx;fb.y-=fy;fb.z-=fz;
        }
        const next:Record<string,{x:number;y:number;z:number}>={};
        for(const n of nodes){
          const p=state.get(n.id),f=force.get(n.id);if(!p||!f)continue;
          p.vx=Math.max(-8,Math.min(8,(p.vx+f.x)*.85));
          p.vy=Math.max(-8,Math.min(8,(p.vy+f.y)*.85));
          p.vz=Math.max(-8,Math.min(8,(p.vz+f.z)*.85));
          p.x+=p.vx;p.y+=p.vy;p.z+=p.vz;
          next[n.id]={x:p.x,y:p.y,z:p.z};
        }
        setPositions(next);
      }
      frame=requestAnimationFrame(tick);
    };
    frame=requestAnimationFrame(tick);
    return()=>{running=false;cancelAnimationFrame(frame)};
  },[nodes,edges,physics]);
  // Fit the current 3D network at the existing camera orientation.
  // Projection uses the same perspective math as the renderer.
  useEffect(() => {
    if (!fitKey || !nodes.length) return;
    const cy=Math.cos(camera.yaw), sy=Math.sin(camera.yaw);
    const cp=Math.cos(camera.pitch), sp=Math.sin(camera.pitch);
    let maxX=1,maxY=1;
    for (const n of nodes) {
      const p=points.current.get(n.id) || seed(n);
      const rx=p.x*cy-p.z*sy, rz=p.x*sy+p.z*cy;
      const ry=p.y*cp-rz*sp, depth=p.y*sp+rz*cp;
      const perspective=850/(850+Math.max(-700,depth));
      maxX=Math.max(maxX,Math.abs(rx*perspective));
      maxY=Math.max(maxY,Math.abs(ry*perspective));
    }
    const zoom=Math.max(.001,Math.min(4,.84*Math.min(W/(2*maxX),H/(2*maxY))));
    setCamera(c=>({...c,zoom}));
  // Fit is only triggered by the toolbar, not every simulation frame.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[fitKey]);
  const projected=useMemo(()=>{
    const result=new Map<string,{x:number;y:number;depth:number;scale:number}>();
    const cy=Math.cos(camera.yaw),sy=Math.sin(camera.yaw);
    const cp=Math.cos(camera.pitch),sp=Math.sin(camera.pitch);
    for(const n of nodes){
      const p=positions[n.id]||seed(n);
      const rx=p.x*cy-p.z*sy, rz=p.x*sy+p.z*cy;
      const ry=p.y*cp-rz*sp, depth=p.y*sp+rz*cp;
      const perspective=850/(850+Math.max(-700,depth));
      const scale=Math.max(.0001,Math.min(2.5,perspective*camera.zoom));
      result.set(n.id,{x:W/2+rx*scale,y:H/2+ry*scale,depth,scale});
    }
    return result;
  },[nodes,positions,camera]);
  const orderedNodes=useMemo(()=>[...nodes].sort((a,b)=>(projected.get(b.id)?.depth||0)-(projected.get(a.id)?.depth||0)),[nodes,projected]);
  const match=search.trim().toLocaleLowerCase();
  const down=(e:PointerEvent<SVGSVGElement>)=>{
    if(e.button!==0)return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    pointer.current={id:e.pointerId,x:e.clientX,y:e.clientY,startX:e.clientX,startY:e.clientY,moved:false};
    movedRecently.current=false;
  };
  const move=(e:PointerEvent<SVGSVGElement>)=>{
    const p=pointer.current;if(!p||p.id!==e.pointerId)return;
    const dx=e.clientX-p.x,dy=e.clientY-p.y;p.x=e.clientX;p.y=e.clientY;
    if(Math.hypot(e.clientX-p.startX,e.clientY-p.startY)>4){p.moved=true;movedRecently.current=true;}
    if(p.moved)setCamera(c=>({...c,yaw:c.yaw+dx*.006,pitch:Math.max(-1.5,Math.min(1.5,c.pitch+dy*.006))}));
  };
  const up=(e:PointerEvent<SVGSVGElement>)=>{
    if(pointer.current?.id!==e.pointerId)return;
    pointer.current=null;
  };
  const wheel=(e:WheelEvent<SVGSVGElement>)=>{
    e.preventDefault();setCamera(c=>({...c,zoom:Math.max(.001,Math.min(4,c.zoom*Math.exp(-e.deltaY*.001)))}));
  };
  const clickNode=(e:MouseEvent<SVGGElement>,id:string)=>{
    e.stopPropagation();if(!movedRecently.current&&!id.startsWith(folderPrefix))onOpenNote(id);
    movedRecently.current=false;
  };
  return <div className="graph-canvas graph-canvas-3d">
    <svg ref={svg} viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Interactive three-dimensional notes and folders graph" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onWheel={wheel}>
      {edges.map((e,i)=>{
        const a=projected.get(e.source),b=projected.get(e.target);if(!a||!b)return null;
        const stroke='#ffffff';
        return <line key={`${e.kind}-${e.source}-${e.target}-${i}`} className="graph-3d-edge" x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={stroke} strokeWidth={0.7} strokeOpacity={Math.max(.2,Math.min(.85,.55-(a.depth+b.depth)/1600))} strokeDasharray={e.kind==='folder'?'5 5':e.kind==='content'?'2 5':undefined}/>;
      })}
      {orderedNodes.map(n=>{
        const p=projected.get(n.id)!;
        const folder=n.kind==='folder',selected=n.id===selectedId;
        const dimmed=!!match&&!`${n.title} ${n.folder}`.toLocaleLowerCase().includes(match);
        const radius=Math.min(14,5+Math.sqrt(n.degree)*2.2);
        return <g key={n.id} className={`graph-3d-node ${selected?'selected':''} ${dimmed?'dimmed':''}`} transform={`translate(${p.x} ${p.y}) scale(${p.scale})`} onClick={e=>clickNode(e,n.id)} style={{cursor:folder?'default':'pointer'}}>
          {folder?<rect x={-11} y={-9} width={22} height={18} rx={4} fill="#e2ad4e" stroke="#ffe0a2" strokeWidth={1.5}/>:<circle r={radius} fill={nodeColor(n.folder)} stroke="#ffffff99" strokeWidth={1}/>}
          <text y={-18} textAnchor="middle" className={folder?'graph-3d-folder-label':''}>{n.title.length>26?n.title.slice(0,25)+'…':n.title}</text>
          <title>{n.title}{n.folder?` — ${n.folder}`:''}</title>
        </g>;
      })}
    </svg>
    {!nodes.length&&<div className="graph-empty">No notes to display in this view.</div>}
    <div className="graph-3d-hint">3D · Drag to orbit · Scroll to zoom · Click notes to open</div>
  </div>;
}