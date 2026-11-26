import {
  StoryboardDraft,
  storyboardDraftSchema,
  validateStoryboardTimeline,
} from '@app/contracts';

function shot(index: number, startMs: number, endMs: number) {
  return {
    index,
    scriptText: `镜头 ${index} 的口播文本`,
    startMs,
    endMs,
    sourceReference: '原文片段',
    audiencePoint: '理解一个信息点',
    subject: '主体',
    action: '动作变化',
    onScreenText: '屏幕文字',
    targetDurationMs: endMs - startMs,
    recommendedSource: 'BROLL' as const,
    recommendationReason: '已有可用素材',
  };
}

function draft(shots: ReturnType<typeof shot>[]): StoryboardDraft {
  return storyboardDraftSchema.parse({
    language: 'zh-CN',
    aspectRatio: '9:16',
    shots,
  });
}

describe('storyboard timeline validation', () => {
  it('accepts continuous shots', () => {
    expect(() => validateStoryboardTimeline(draft([shot(1, 0, 3000), shot(2, 3000, 6000)]))).not.toThrow();
  });

  it('rejects overlapping shots', () => {
    expect(() => validateStoryboardTimeline(draft([shot(1, 0, 4000), shot(2, 3000, 6000)]))).toThrow(/overlaps/);
  });

  it('rejects gaps larger than one second', () => {
    expect(() => validateStoryboardTimeline(draft([shot(1, 0, 3000), shot(2, 5000, 8000)]))).toThrow(/gap/);
  });
});
