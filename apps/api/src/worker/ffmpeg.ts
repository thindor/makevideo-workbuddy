import { spawn } from 'node:child_process';
import { copyFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';

export interface RenderShot {
  ordinal: number;
  scriptText: string;
  startMs: number;
  endMs: number;
  subject: string;
  action: string;
  onScreenText?: string;
  sourceReference?: string | null;
  /** B-roll 素材本地路径（图片或视频），由 Worker 从 OSS 下载到临时目录 */
  mediaLocalPath?: string;
  mediaIsVideo?: boolean;
  /** Agent 生成的画面自带标题/标注，跳过渲染器的 subject/action 叠加，避免文字撞车 */
  mediaIsAgentVisual?: boolean;
  /** 逐句字幕（相对本镜时长，秒）：按配音字级时间戳切换，保证 skill 动画播完后画面仍随口播推进 */
  captions?: Array<{ start: number; end: number; text: string }>;
  /** 长视频剪辑入点（毫秒） */
  inPointMs?: number;
  /** 短视频慢放系数：源时长 / 目标时长，>1 表示减速 */
  playbackRate?: number;
}

export interface RenderInput {
  shots: RenderShot[];
  audioLocalPath: string;
  outputLocalPath: string;
  width: number;
  height: number;
  fps: number;
  fontPath?: string;
}

export interface RenderOutput {
  outputPath: string;
  durationMs: number;
  sizeBytes: number;
}

function run(bin: string, args: string[], cwd?: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], cwd });
    let stderr = '';
    child.stderr?.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${bin} exited ${code}: ${stderr.slice(-1500)}`));
    });
  });
}

/** 按字符数折行，返回带 \n 的文本（写入 textfile 供 drawtext 读取） */
function wrapText(text: string, maxChars: number): string {
  const lines: string[] = [];
  for (const char of text) {
    if (!lines.length || lines[lines.length - 1].length >= maxChars) lines.push('');
    lines[lines.length - 1] += char;
  }
  return lines.join('\n') || ' ';
}

const PALETTE = [
  '0x14213d', '0x1b3a4b', '0x2d1b4e', '0x3d1b2e', '0x143d2b',
  '0x3d2f14', '0x1b2d3d', '0x2e1b3d', '0x142f3d', '0x3d1b34',
];

/**
 * 渲染：优先用 B-roll 素材作为镜头底图（图片静帧 / 视频片段，含慢放与截取），
 * 无素材时用随序号变化的色块。叠加主体/动作/字幕/原文依据后逐镜拼接，混入口播音频。
 */
export async function renderVideo(input: RenderInput): Promise<RenderOutput> {
  const workDir = join(tmpdir(), `mv-render-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  await mkdir(workDir, { recursive: true });
  try {
    const { width, height, fps, shots } = input;

    const fontName = 'font.ttc';
    const fontSource = input.fontPath || 'C:/Windows/Fonts/msyh.ttc';
    await copyFile(fontSource, join(workDir, fontName));
    const fontArg = `fontfile=${fontName}:`;

    const textsDir = join(workDir, 'texts');
    await mkdir(textsDir, { recursive: true });

    const clipPaths: string[] = [];
    for (let i = 0; i < shots.length; i += 1) {
      const shot = shots[i];
      const durationMs = Math.max(500, shot.endMs - shot.startMs);
      const duration = durationMs / 1000;
      const outPath = `shot-${String(i).padStart(3, '0')}.mp4`;

      const subjectFile = `s${i}.txt`;
      const actionFile = `a${i}.txt`;
      const subtitleFile = `u${i}.txt`;
      const indexFile = `i${i}.txt`;
      const sourceFile = `r${i}.txt`;
      await writeFile(join(textsDir, subjectFile), wrapText(shot.subject || '要点', 16), 'utf8');
      await writeFile(join(textsDir, actionFile), wrapText(shot.action || '', 20), 'utf8');
      await writeFile(join(textsDir, subtitleFile), wrapText(shot.scriptText || shot.onScreenText || '', 18), 'utf8');
      await writeFile(join(textsDir, indexFile), `${i + 1}/${shots.length}`, 'utf8');
      await writeFile(join(textsDir, sourceFile), shot.sourceReference ? wrapText(`依据: ${shot.sourceReference}`, 22) : ' ', 'utf8');

      const drawText = (
        file: string,
        fontSize: number,
        y: string,
        color = 'white',
        box = '',
      ) =>
        `drawtext=${fontArg}textfile=texts/${file}:fontcolor=${color}:fontsize=${fontSize}:x=(w-text_w)/2:y=${y}${box}`;
      // Agent 画面（条形图等）顶部自己画了标题和标注，再叠 subject/action 会文字重叠。
      // 这类镜头只保留底部字幕、序号、原文依据。
      const overlays: string[] = [];
      if (!shot.mediaIsAgentVisual) {
        overlays.push(drawText(subjectFile, Math.round(width * 0.062), 'h*0.10', 'white', ':box=1:boxcolor=black@0.45:boxborderw=20'));
        overlays.push(drawText(actionFile, Math.round(width * 0.040), 'h*0.24', '0xFFD966', ':box=1:boxcolor=black@0.35:boxborderw=14'));
      }
      if (shot.captions && shot.captions.length > 0) {
        // 字幕按真实发声时刻切换：每一个新句子都是一次与口播语义对应的画面变化。
        for (const [j, caption] of shot.captions.entries()) {
          const file = `c${i}_${j}.txt`;
          const text = caption.text.trim() || ' ';
          await writeFile(join(textsDir, file), wrapText(text, 18), 'utf8');
        }
        shot.captions.forEach((caption, j) => {
          overlays.push(drawText(
            `c${i}_${j}.txt`,
            Math.round(width * 0.038),
            'h*0.84',
            'white',
            `:box=1:boxcolor=black@0.62:boxborderw=18:expansion=none:enable='between(t,${caption.start},${caption.end})'`,
          ));
        });
      } else {
        overlays.push(drawText(subtitleFile, Math.round(width * 0.038), 'h*0.68', 'white', ':box=1:boxcolor=black@0.62:boxborderw=18'));
      }
      overlays.push(drawText(indexFile, Math.round(width * 0.03), '40', 'white@0.7'));
      overlays.push(drawText(sourceFile, Math.round(width * 0.024), 'h*0.95', 'white@0.6'));
      const textOverlays = overlays.join(',');

      let hasMedia = false;
      let mediaRel = '';
      if (shot.mediaLocalPath) {
        try {
          const s = await stat(shot.mediaLocalPath);
          if (s.size > 0) {
            mediaRel = `media_${i}_${basename(shot.mediaLocalPath).replace(/[^\w.]/g, '_')}`;
            await copyFile(shot.mediaLocalPath, join(workDir, mediaRel));
            hasMedia = true;
          }
        } catch {
          hasMedia = false;
        }
      }

      let ffmpegArgs: string[];
      if (hasMedia) {
        // 素材作为底图：cover 裁剪铺满，视频按 setpts 慢放/截取，图片 loop 静帧
        const scale = `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},setsar=1,fps=${fps}`;
        if (shot.mediaIsVideo) {
          const rate = shot.playbackRate && shot.playbackRate > 1 ? shot.playbackRate : 1;
          const seek = shot.inPointMs && shot.inPointMs > 0 ? ['-ss', String(shot.inPointMs / 1000)] : [];
          const pts = rate > 1 ? `setpts=${rate}*PTS,` : '';
          const vf = `${pts}${scale},${textOverlays}`;
          ffmpegArgs = [
            '-y', ...seek, '-i', mediaRel,
            '-vf', vf,
            '-t', String(duration),
            '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', String(fps), '-an', outPath,
          ];
        } else {
          const vf = `${scale},${textOverlays}`;
          ffmpegArgs = [
            '-y', '-loop', '1', '-i', mediaRel,
            '-vf', vf,
            '-t', String(duration),
            '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', String(fps), '-an', outPath,
          ];
        }
      } else {
        const bg = PALETTE[i % PALETTE.length];
        const colorSrc = `color=c=${bg}:s=${width}x${height}:r=${fps}:d=${duration}`;
        const filter = [colorSrc, textOverlays].join(',');
        ffmpegArgs = [
          '-y', '-f', 'lavfi', '-i', filter,
          '-t', String(duration),
          '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', String(fps), '-an', outPath,
        ];
      }

      await run('ffmpeg', ffmpegArgs, workDir);
      clipPaths.push(outPath);
    }

    const listPath = 'list.txt';
    await writeFile(join(workDir, listPath), clipPaths.map((p) => `file '${p}'`).join('\n'), 'utf8');
    await run('ffmpeg', ['-y', '-f', 'concat', '-safe', '0', '-i', listPath, '-c', 'copy', 'video-only.mp4'], workDir);

    const audioAbs = input.audioLocalPath.replace(/\\/g, '/');
    await run(
      'ffmpeg',
      [
        '-y', '-i', 'video-only.mp4', '-i', audioAbs,
        '-c:v', 'copy', '-c:a', 'aac', '-b:a', '128k',
        '-shortest', '-movflags', '+faststart', input.outputLocalPath.replace(/\\/g, '/'),
      ],
      workDir,
    );

    const result = await readFile(input.outputLocalPath);
    const durationMs = shots.reduce((sum, s) => sum + Math.max(500, s.endMs - s.startMs), 0);
    return { outputPath: input.outputLocalPath, durationMs, sizeBytes: result.length };
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
