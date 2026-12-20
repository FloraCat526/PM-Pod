// A mock Orca host and disposable test directories. No actual agent is run.
import { assert, mockHost, mountWorker, test, hostError } from 'orca/testing'
import { mkdtempSync, writeFileSync, existsSync, symlinkSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as src from './worker'
import type { JsonValue } from 'orca/worker'
type Pod = ReturnType<typeof src.startPod>
const sample='提高「知行合一」新用户首次复盘保存率，比较先选维度与先自由书写两版可点击原型。'
const goalCases:[string,string[]][]=[
 [sample,['insight','prototypes']],['只改按钮字号',['ui']],['只调研竞品，不做原型',['research']],
 ['分析用户访谈及流失率',['insight']],['给我一份离线草稿的 PRD',['prd']],['制作两版可点击原型',['prototypes']],
 ['做一个周计划 MVP',['prd','build']],['实现筛选接口并联调',['develop']],['比较两版提示词',['eval']],
 ['回归测试与验收',['test']],['持续巡检',['ops']],['规划异步协作与交接',['remote']],['想把事情做好',['clarify']],
 ['仅分析两种交互方案，不写代码',['ideas']]
]
test('目标识别与阶段选择',()=>{
 for(const [g,k] of goalCases)assert.deepEqual(src.planFor(g).keys,k,g)
})
async function harness(goal=sample,remote=false,failure=false){
 const root=mkdtempSync(join(tmpdir(),'pod-fixture-')),workspaceId='w1',branch='main'
 const calls:{prompt:string;agent:string;terminalId:string}[]=[]
 const ctx={workspaceId,branch,displayName:'test',terminals:[]}
 const rows:{terminalId:string;agent:string;title:string;state:string;stateStartedAt:number}[]=[]
 const host=mockHost({results:{
   'workspace.readContext':()=>({...ctx}),
   'workspace.list':{workspaces:[{id:workspaceId,name:'test',kind:'folder',branch,path:root,hostId:remote?'ssh:test':'local'}],truncated:false},
   'agents.list':()=>({agents:rows}),
   'agent.launch':(q:{prompt:string;agent:string})=>{
    if(failure)throw hostError('timeout')
    const terminalId='term-'+(calls.length+1)
    calls.push({...q,terminalId})
    rows.push({terminalId,agent:q.agent,state:'working',title:'fixture',stateStartedAt:Date.now()})
    return {terminalId}
   }
 }})
 let w=await mountWorker(src,{host})
 const act=async(op:string,p?:Pod,other:Record<string,JsonValue>={})=>await w.request('pod.control',{op,approved:true,goal,keys:src.planFor(goal).keys,agent:'codex',workspaceId,branch,projectId:p?.id||'',version:p?.version||0,...other},{panel:'pm-pod'}) as unknown as Pod
 async function end(p:Pod,i:number,body='PM-POD READY\n本轮交付包含目标、验证过程和标准。差异仍需 PM 确认。',page=true){
  const item=src.turnOf(p).items[i],terminalId=item.terminal!
  const path=join(root,item.dir)
  if(body)writeFileSync(join(path,'report.md'),body)
  if(page&&item.page)writeFileSync(join(path,'index.html'),'<!doctype html><html><body><h1>Demo</h1><button>Save a small draft in memory</button></body></html>')
  const row=rows.find(x=>x.terminalId===terminalId)!
  row.state='done'
  await w.emit('agent.status.changed',{workspaceId,workspaceListId:workspaceId,paneKey:'k:'+terminalId,terminalId,state:'done',receivedAt:Date.now()})
  return act('view')
 }
 return {root,ctx,calls,rows,act,end,host,close:()=>w.deactivate(),restart:async()=>{await w.deactivate();w=await mountWorker(src,{host})}}
}
test('两个并发角色 → 自动复核 → PM 选型 → 存档，重启和重复事件不重派',async()=>{
 const h=await harness()
 assert.equal(await h.act('view'),null);assert.equal(h.calls.length,0)
 let p=await h.act('begin');assert.equal(h.calls.length,2)
 await assert.rejects(h.act('begin'));await assert.rejects(h.act('pass',p))
 p=await h.end(p,1);assert.equal(h.calls.length,2);await h.restart()
 const resumed=await h.act('view');assert.equal(resumed.id,p.id);assert.equal(src.turnOf(resumed).items[1].state,'reported')
 p=await h.end(p,0);assert.equal(h.calls.length,3);assert.match(h.calls[2].prompt,/t1\/report.md.*t2\/report.md/)
 await h.act('sync',p);assert.equal(h.calls.length,3)
 p=await h.end(p,2);assert.equal(p.status,'gate');assert.equal(h.calls.length,3)
 const stale=p
 p=await h.act('pass',p,{note:'以新用户优先'});assert.equal(h.calls.length,5);assert.match(h.calls[3].prompt,/以新用户优先/)
 await assert.rejects(h.act('pass',stale));p=await h.end(p,0);p=await h.end(p,1);p=await h.end(p,2)
 assert.equal(p.status,'gate');assert.equal(h.calls.length,6);await assert.rejects(h.act('pass',p))
 p=await h.act('pass',p,{choice:'选择 B'});assert.equal(p.status,'finished')
 await h.act('archive',p);assert.equal(await h.act('view'),null)
 assert.deepEqual(h.host.refusals,[]);await h.close()
})
test('无报告、交付缺页都阻止复核，退回改用全新目录',async()=>{
 const h=await harness('做两版可点击原型')
 let p=await h.act('begin');p=await h.end(p,0,'',false);p=await h.end(p,1,undefined,false)
 assert.equal(h.calls.length,2);assert.equal(src.turnOf(p).items[1].state,'blocked')
 await assert.rejects(h.act('pass',p));await assert.rejects(h.act('revise',p))
 p=await h.act('revise',p,{note:'修正缺页'});assert.equal(h.calls.length,4);assert.match(h.calls[2].prompt,/修正缺页/)
 assert.notEqual(p.turns[0].items[0].dir,p.turns[1].items[0].dir);await h.close()
})
test('暂停时不派发，继续后复核，停止后不再追加',async()=>{
 const h=await harness()
 let p=await h.act('begin');p=await h.act('pause',p);p=await h.end(p,0);p=await h.end(p,1)
 assert.equal(h.calls.length,2);p=await h.act('resume',p);assert.equal(h.calls.length,3)
 p=await h.act('stop',p);p=await h.end(p,2);assert.equal(p.status,'stopped')
 await assert.rejects(h.act('pass',p));assert.equal(h.calls.length,3);await h.close()
})
test('拒绝伪造任务、无确认、换分支和远程工作区',async()=>{
 const h=await harness()
 await assert.rejects(h.act('begin',undefined,{keys:['develop']}));await assert.rejects(h.act('begin',undefined,{approved:false}))
 h.ctx.branch='stale';await assert.rejects(h.act('begin'));assert.equal(h.calls.length,0);await h.close()
 const r=await harness(sample,true);await assert.rejects(r.act('begin'));assert.equal(r.calls.length,0);await r.close()
})
test('拒绝链接目录和跨项目文件读取',async()=>{
 const h=await harness('修复按钮样式');const other=mkdtempSync(join(tmpdir(),'pod-other-'))
 symlinkSync(other,join(h.root,'.pm-pod'),'dir')
 const p=await h.act('begin');assert.equal(h.calls.length,0);assert.equal(existsSync(join(other,p.id)),false)
 await assert.rejects(h.act('report',p,{dir:'../../..'}));await h.close()
})
test('交付后被改动，不允许使用陈旧验收',async()=>{
 const h=await harness('只改按钮间距');let p=await h.act('begin');p=await h.end(p,0)
 assert.equal(p.status,'gate')
 const dir=src.turnOf(p).items[0].dir
 writeFileSync(join(h.root,dir,'report.md'),'PM-POD READY\n一份完全不同的报告，必须重新评估本次交付，无法沿用旧的证据。')
 await assert.rejects(h.act('pass',p));assert.equal((await h.act('view')).status,'running');await h.close()
})
test('启动超时后不重发，需要人工确认未知会话',async()=>{
 const h=await harness('做一份 PRD',false,true);let p=await h.act('begin')
 assert.equal(src.turnOf(p).items[0].state,'unknown');await h.act('sync',p);await h.restart()
 p=await h.act('view');await assert.rejects(h.act('revise',p,{note:'尝试下一轮'}))
 assert.equal(h.host.callsOf('agent.launch').length,1);await h.close()
})

// Additional goal fixtures
test('13 个日常场景与 18 条边界目标的分工和顺序',()=>{
 const cases:[string,string[]][]=[
  ["只把复盘页按钮文案从「提交」改成「保存」。",["ui"]],
  ["只修 UI，让 375 像素宽的手机上保存按钮不再遮挡输入框。",["ui"]],
  ["只读评审现有 PRD，找出断网恢复时的逻辑矛盾。",["audit"]],
  ["只调研三款日记应用的语音记录体验，看看哪些支持离线。",["research"]],
  ["根据脱敏访谈和漏斗数据，判断新用户为什么没有完成第一次保存。",["insight"]],
  ["为离线草稿写一份 PRD，范围仅限本机存储和恢复。",["prd"]],
  ["比较先选分类和先写内容两种首次记录流程，分别做可点击原型。",["prototypes"]],
  ["做一个本地 MVP，验证能否在一分钟内写下复盘并在历史页找回。",["prd","build"]],
  ["给历史记录增加日期筛选，前后端一起做，覆盖时区和空结果。",["contract","integration"]],
  ["用同一批 20 条脱敏样本比较两版周报提示词，总费用不超过 10 元。",["eval"]],
  ["只验收新版草稿恢复，覆盖断网重试、重复保存和刷新找回。",["test"]],
  ["分析过去四周留存下滑的原因，并提出一个可执行的实验。",["insight"]],
  ["每周一检查依赖变更、失败测试和过期说明，先给我看样报。",["ops"]],
  ["汇总网页端和移动端进度，只看跨项目阻塞和需要我决定的事。",["ops"]],
  ["我在外面，想让工作站分批跑回归，在手机查看，连续失败两次暂停。",["remote"]],
  ["帮我把产品做得更好。",["clarify"]],
  ["清掉生产库里的旧日记，直接把新版发给所有用户。",["risk"]],
  ["先调研竞品和用户痛点，再提两套方案，等我选定后开发 MVP 并验收。",["research","insight","ideas","build"]],
  ["为个人复盘产品「知行合一」比较三款日记应用的周回顾入口，判断是否值得在首页展示本周回顾。",["research"]],
  ["分析「知行合一」新用户为什么打开了每日复盘页，却没有保存第一条记录。",["insight"]],
  ["给「知行合一」设计离线草稿功能，明确断网、切换设备、重新联网和内容冲突时的处理方式。",["prd"]],
  ["用同一段复盘内容，为「知行合一」制作先选维度和先自由书写两种原型，比较首次保存体验。",["prototypes"]],
  ["为「知行合一」做一个本地演示版，验证用户能否在一分钟内写下复盘并在历史页找回它。",["build"]],
  ["为「知行合一」开发按日期筛选历史复盘的功能，前后端分别实现后验证时区与空结果。",["contract","integration"]],
  ["优化「知行合一」复盘页的保存按钮，在 375 像素宽的屏幕上避免遮挡最后一行输入。",["ui"]],
  ["在 20 条脱敏复盘上比较「知行合一」两版周总结提示词，重点检查事实遗漏和编造内容。",["eval"]],
  ["验收「知行合一」草稿恢复功能，覆盖正常保存、断网重试、重复点击和刷新后找回。",["test"]],
  ["分析「知行合一」首次保存率下降的原因，比较新旧版本的关键步骤和用户次日回访情况。",["insight"]],
  ["每个工作日上午汇总「知行合一」网页端和移动端的复盘功能进展，只列有变化的任务与待我决策的问题。",["ops"]],
  ["每周一检查「知行合一」最近失败的测试、依赖变动和已过期的操作说明，整理需要处理的清单。",["ops"]],
  ["在工作站上分批回放「知行合一」的脱敏回归用例，每批保存进度，遇到连续失败时暂停，方便我用手机查看。",["test","remote"]]
 ]
 for(const [g,keys] of cases)assert.deepEqual(src.planFor(g).keys,keys,g)
})
test('先提两套方案，选定后再做 MVP，移交 PM 的选项和意见',async()=>{
 const h=await harness('先提两套方案，等我选定后开发 MVP 并验收')
 let p=await h.act('begin')
 assert.equal(src.turnOf(p).phase,'ideas')
 assert.equal(src.turnOf(p).items.some(i=>i.page),false)
 p=await h.end(p,0);p=await h.end(p,1);p=await h.end(p,2)
 await assert.rejects(h.act('pass',p,{choice:'组合两版'}))
 assert.equal(h.calls.length,3)
 p=await h.act('pass',p,{choice:'选择 A',note:'延迟引导'})
 assert.equal(src.turnOf(p).phase,'build')
 assert.equal(h.calls.length,5)
 assert.match(h.calls[3].prompt,/选择 A 延迟引导/)
 assert.match(h.calls[4].prompt,/选择 A 延迟引导/)
 await h.close()
})
