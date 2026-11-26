import { config } from 'dotenv';
config({ path: './.env' });
import WebSocket from 'ws';
const key = process.env.DASHSCOPE_API_KEY;
const taskId = 'probe-' + Date.now();
const ws = new WebSocket('wss://dashscope.aliyuncs.com/api-ws/v1/inference', { headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' } });
const words = [];
const text = '一千亿美元的预算挂在屏幕顶上，一辆法拉利三十万，一辆私人飞机一个亿。';
let started = false;
ws.on('open', () => {
  ws.send(JSON.stringify({ header: { action: 'run-task', task_id: taskId, streaming: 'duplex' }, payload: { input: {}, task_group: 'audio', task: 'tts', function: 'SpeechSynthesizer', model: 'qwen3-tts-flash', parameters: { text_type: 'PlainText', voice: 'longanhuan_v3.1', format: 'wav', sample_rate: 22050, word_timestamp_enabled: true } } }));
});
ws.on('message', (raw) => {
  let m; try { m = JSON.parse(raw.toString()); } catch { return; }
  const ev = m.header?.event;
  if (ev === 'task-started') {
    ws.send(JSON.stringify({ header: { action: 'continue-task', task_id: taskId, streaming: 'duplex' }, payload: { input: { text } } }));
    ws.send(JSON.stringify({ header: { action: 'finish-task', task_id: taskId, streaming: 'duplex' }, payload: { input: {} } }));
  } else if (ev === 'result-generated') {
    const s = m.payload?.output?.sentence;
    if (s?.words) for (const w of s.words) words.push({ text: w.text, begin: w.begin_time, end: w.end_time });
  } else if (ev === 'task-finished') {
    console.log(JSON.stringify(words));
    ws.close();
  } else if (ev === 'task-failed') { console.log('FAIL', m.header?.error_message); ws.close(); }
});
setTimeout(()=>{console.log('TIMEOUT');ws.close();}, 30000);
