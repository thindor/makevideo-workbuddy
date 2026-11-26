const WebSocket = require('ws');
// 密钥只从环境变量读取，禁止写进代码或提交到仓库。
const key = process.env.DK;
if (!key) {
  console.error('请先用环境变量 DK 提供 DashScope API Key');
  process.exit(1);
}
const taskId = 'probe-' + Date.now();
const ws = new WebSocket('wss://dashscope.aliyuncs.com/api-ws/v1/inference', { headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' } });
const words = [];
const text = '一千亿美元的预算挂在屏幕顶上，一辆法拉利三十万，一辆私人飞机一个亿。';
ws.on('open', () => ws.send(JSON.stringify({ header: { action: 'run-task', task_id: taskId, streaming: 'duplex' }, payload: { input: {}, task_group: 'audio', task: 'tts', function: 'SpeechSynthesizer', model: 'qwen-audio-3.1-tts-flash', parameters: { text_type: 'PlainText', voice: 'longanhuan_v3.1', format: 'wav', sample_rate: 22050, word_timestamp_enabled: true } } })));
ws.on('message', (raw) => { let m; try { m = JSON.parse(raw.toString()); } catch { return; } const ev = m.header?.event;
  if (ev === 'task-started') { ws.send(JSON.stringify({ header: { action: 'continue-task', task_id: taskId, streaming: 'duplex' }, payload: { input: { text } } })); ws.send(JSON.stringify({ header: { action: 'finish-task', task_id: taskId, streaming: 'duplex' }, payload: { input: {} } })); }
  else if (ev === 'result-generated') { const s = m.payload?.output?.sentence; if (s?.words) for (const w of s.words) words.push({ t: w.text, b: w.begin_time, e: w.end_time }); }
  else if (ev === 'task-finished') { console.log('WORDS=' + JSON.stringify(words)); ws.close(); }
  else if (ev === 'task-failed') { console.log('FAIL ' + (m.header?.error_message||'')); ws.close(); }
});
setTimeout(()=>{console.log('TIMEOUT words=' + words.length);ws.close();}, 30000);
