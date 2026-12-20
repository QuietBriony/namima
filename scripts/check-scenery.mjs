import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";

function context(){
  const calls=[];
  return new Proxy({calls},{
    get(target,key){
      if(key in target)return target[key];
      if(String(key).startsWith("create"))return (...args)=>{calls.push([key,...args]);return {addColorStop(){}};};
      return (...args)=>calls.push([key,...args.map(value=>typeof value==="object" ? "canvas" : value)]);
    },
    set(target,key,value){target[key]=value;return true;}
  });
}
const sandbox={window:{}};vm.createContext(sandbox);
vm.runInContext(readFileSync(process.argv[2] || "scenery.js","utf8"),sandbox);
const lib=sandbox.window.NamimaScenery,canvases=[];
const makeCanvas=()=>{const ctx=context();const canvas={width:0,height:0,getContext:()=>ctx};canvases.push(canvas);return canvas;};
const renderer=lib.create(makeCanvas),target=context();
renderer.draw(target,"water_day",390,844,0);
const first=canvases.length;
for(let i=0;i<60;i++)renderer.draw(target,"water_day",390,844,i/30);
assert.equal(canvases.length,first,"Frames reuse a backdrop instead of generating gradients/canvases every frame");
renderer.draw(target,"garden_morning",390,844,3);
assert.equal(renderer.snapshot().buffers,2);
renderer.draw(target,"transparent_evening",390,844,3.3);
assert.equal(canvases.filter(c=>c.width>1).length,2,"Rapid scene switching releases the superseded backdrop");
renderer.draw(target,"transparent_evening",390,844,6);
assert.equal(canvases.filter(c=>c.width>1).length,1,"A completed transition releases the previous scene");
renderer.draw(target,"soft_sleep",390,844,7,{reducedMotion:true,opacity:.1});
assert.equal(renderer.snapshot().buffers,1,"Reduced motion completes a scene change immediately");
assert.equal(target.globalAlpha,1,"The reduced-motion replacement is opaque, with no fading old scene");
renderer.draw(target,"soft_sleep",4000,3000,8);
assert.equal(canvases.at(-1).width,1600,"Large displays cannot allocate unbounded backdrop textures");
assert.equal(canvases.filter(c=>c.width>1).length,1,"Resize releases old buffers");

const shapes=new Set();
for(const mood of ["water_day","garden_morning","family_room","transparent_evening","soft_sleep"]){
  const before=canvases.length,r=lib.create(makeCanvas);r.draw(target,mood,390,844,0);
  shapes.add(JSON.stringify(canvases[before].getContext().calls));
}
assert.equal(shapes.size,5,"All five scenes draw different geometry, beyond a palette change");

const garden=lib.create(makeCanvas), leaves=context();
const sources=Array.from({length:30},(_,i)=>({x:10+i,y:140,xNorm:.5,scene:"garden_morning",kind:"echo",t0:0}));
garden.draw(leaves,"garden_morning",390,844,.5,{sources});
assert.equal(leaves.calls.filter(c=>c[0]==="ellipse").length,6,"Only the last six onsets open leaves");
assert.ok(!leaves.calls.some(c=>c[0].startsWith("create")),"No gradients or canvases in animated accents");
const still=t=>{const c=context();garden.draw(c,"garden_morning",390,844,t,{sources,reducedMotion:true});return c.calls;};
assert.deepEqual(still(.2),still(1.9),"Reduced motion holds the leaves steady");
assert.ok(!still(3).some(c=>c[0]==="ellipse"),"Accents expire with no additional timers");

if(!process.argv.includes("--renderer-only")){
  let clock=0;const nodes=new Map();
  const ui=id=>{if(!nodes.has(id))nodes.set(id,{textContent:"",value:0,hidden:false,setAttribute(){}});return nodes.get(id);};
  const sb={window:{NamimaScenery:lib,AudioEngine:{setMood(){},setMoodProfile(){},setAuto(){},start(){throw Error("Scene controls cannot start audio");}}},
    document:{readyState:"loading",addEventListener(){},getElementById:ui,body:{setAttribute(){}}},console,
    URL,URLSearchParams,millis:()=>clock,random:(a,b)=>(a+b)/2,windowWidth:390,navigator:{userAgent:"Desktop test"}};
  vm.createContext(sb);vm.runInContext(readFileSync("sketch.js","utf8"),sb);
  sb.setAuto(true);
  assert.equal(sb.namimaSnapshot().active_mood,"garden_morning","Enabling auto responds immediately");
  assert.equal(sb.namimaSnapshot().started,false,"Choosing a scene never unlocks playback");
  clock=34999;sb.advanceAutoMood(clock);assert.equal(sb.namimaSnapshot().active_mood,"garden_morning");
  clock=35000;sb.advanceAutoMood(clock);assert.equal(sb.namimaSnapshot().active_mood,"transparent_evening");
  sb.setMood("family_room",{manual:true});clock=69999;sb.advanceAutoMood(clock);
  assert.equal(sb.namimaSnapshot().active_mood,"family_room","Manual selection gets a fresh interval");
  clock=70000;sb.advanceAutoMood(clock);assert.equal(sb.namimaSnapshot().active_mood,"soft_sleep");
  sb.setAuto(false);clock=1000000;sb.advanceAutoMood(clock);assert.equal(sb.namimaSnapshot().active_mood,"soft_sleep","Auto off holds the selected scene");
  sb.cycleScene();assert.equal(sb.namimaSnapshot().active_mood,"water_day");
  assert.equal(sb.isMobile(),true,"Narrow desktop-browser viewports use the mobile particle budget too");
  sb.window.location=new URL("https://quietbriony.github.io/namima/?scene=garden_morning&view=orbit&trace=local&start=1#unshared");
  sb.restoreSceneLink();
  assert.equal(sb.window.namimaAdapter.sceneUrl(),"https://quietbriony.github.io/namima/?scene=garden_morning&view=orbit");
  assert.equal(ui("sceneNote").href,"https://music-stack.pages.dev/lyric-lab.html?listen=water&scene=garden_morning&view=orbit#listen-notes");
  sb.window.location.search="?scene=__proto__";
  sb.restoreSceneLink();
  assert.equal(sb.namimaSnapshot().active_mood,"garden_morning","Unknown settings cannot overwrite the current scene");
  sb.cycleVisualMode();sb.cycleScene();
  assert.equal(ui("sceneNote").href,"https://music-stack.pages.dev/lyric-lab.html?listen=water&scene=transparent_evening#listen-notes");
  assert.equal(sb.namimaSnapshot().started,false);
  clock=1100000;sb.setAuto(true);
  clock+=10000;sb.quietForPageLifecycle("background");
  const pausedScene=sb.namimaSnapshot().active_mood;
  clock+=120000;sb.advanceAutoMood(clock);
  assert.equal(sb.namimaSnapshot().active_mood,pausedScene,"Writing a note cannot skip ahead in the journey");
  sb.resumeAutoClock(clock);
  clock+=24999;sb.advanceAutoMood(clock);assert.equal(sb.namimaSnapshot().active_mood,pausedScene);
  clock+=1;sb.advanceAutoMood(clock);assert.notEqual(sb.namimaSnapshot().active_mood,pausedScene);
}
console.log("Namima scenery: 5 geometries, cached frames, bounded transitions, reduced motion, resize and direct/auto controls passed");
