import { assert, mockHost, mountWorker, test, hostError } from 'orca/testing'
import * as source from './worker'
const ctx = { workspaceId: 'local:w1', branch: 'idea', displayName: '测试项目', terminals: [] }
const input = { approved: true, workspaceId: ctx.workspaceId, branch: 'idea', agent: 'codex',
  requestId: 'pod-123456789', prompt:'# PM Pod｜仅测试\n' + '不执行实际任务。'.repeat(10) }
const caller = { panel: 'pm-pod' }
async function make(context: typeof ctx | null = ctx, fail = false) {
  const host = mockHost({ results: {
    'workspace.readContext': context,
    'agent.launch': () => { if (fail) throw hostError('timeout'); return { terminalId: 'mock-1' } }
  }})
  const worker = await mountWorker(source,{host})
  return {worker, host}
}
test('确认后只启动一个协调者，并阻止重放',async()=>{
  const {worker,host} = await make()
  assert.equal(host.calls.length,0)
  assert.deepEqual(await worker.request('brief.start',input,caller),{terminalId:'mock-1'})
  await assert.rejects(worker.request('brief.start',input,caller))
  assert.deepEqual(host.callsOf('agent.launch'),[{workspaceId:ctx.workspaceId,agent:'codex',prompt:input.prompt}])
  assert.deepEqual(worker.refusals,[])
  await worker.deactivate()
})
test('拒绝跨工作区、切换分支或未选工作区',async()=>{
  for(const scope of [null,{...ctx,workspaceId:'new'},{...ctx,branch:'other'}]){
    const {worker,host}=await make(scope)
    await assert.rejects(worker.request('brief.start',input,caller))
    assert.equal(host.callsOf('agent.launch').length,0)
    await worker.deactivate()
  }
})
test('校验来源、参数、明确同意及文本长度',async()=>{
  const {worker,host}=await make()
  for(const change of [{approved:false},{agent:'not-an-agent'},{requestId:''},{prompt:'x'},{prompt:input.prompt+'x'.repeat(8000)},{prompt:input.prompt+'\x1b'}]){
    await assert.rejects(worker.request('brief.start',{...input,...change},caller))
  }
  await assert.rejects(worker.request('brief.start',input,{panel:'not-pod'}))
  assert.equal(host.callsOf('agent.launch').length,0)
  await worker.deactivate()
})
test('超时后不自动重试，不把启动当完成',async()=>{
  const {worker,host}=await make(ctx,true)
  await assert.rejects(worker.request('brief.start',input,caller))
  await assert.rejects(worker.request('brief.start',input,caller))
  assert.equal(host.callsOf('agent.launch').length,1)
  await worker.deactivate()
})
