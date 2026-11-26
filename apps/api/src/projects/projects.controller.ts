import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { SessionGuard, RequestWithUser } from '../auth/guards';
import { StorageProvider } from '../providers/storage.provider';
import { TtsProvider } from '../providers/tts.provider';
import { CreditsService } from '../credits/credits.service';
import { CreditRulesService } from '../credits/credit-rules.service';
import { AppError, ErrorCode } from '../common/errors';
import { ProjectsService } from './projects.service';
import {
  CreateProjectDto,
  GenerateAudioDto,
  PreviewTtsDto,
  SaveScriptDto,
  SelectCandidateDto,
  SetShotSkillDto,
  UpdateShotDto,
} from './dto';

@ApiTags('projects')
@Controller('projects')
@UseGuards(SessionGuard)
export class ProjectsController {
  constructor(
    private readonly projects: ProjectsService,
    private readonly storage: StorageProvider,
    private readonly tts: TtsProvider,
    private readonly credits: CreditsService,
    private readonly rules: CreditRulesService,
  ) {}

  @Get()
  list(@Req() req: RequestWithUser) {
    return this.projects.list(req.user!.workspaceId);
  }

  @Post()
  create(@Req() req: RequestWithUser, @Body() dto: CreateProjectDto) {
    return this.projects.create(req.user!.workspaceId, dto);
  }

  /** 工作台轮询用的轻量进度接口：返回 revision，变化时才需要拉全量详情。 */
  @Get(':id/progress')
  progress(@Req() req: RequestWithUser, @Param('id') id: string) {
    return this.projects.progress(req.user!.workspaceId, id);
  }

  @Get(':id')
  detail(@Req() req: RequestWithUser, @Param('id') id: string) {
    return this.projects.detail(req.user!.workspaceId, id);
  }

  @Delete(':id')
  remove(
    @Req() req: RequestWithUser,
    @Param('id') id: string,
    @Query('deleteAssets') deleteAssets?: string,
  ) {
    return this.projects.remove(req.user!.workspaceId, id, deleteAssets === 'true');
  }

  @Post(':id/script:generate')
  generateScript(@Req() req: RequestWithUser, @Param('id') id: string) {
    return this.projects.generateScript(req.user!.workspaceId, id);
  }

  @Post(':id/script')
  saveScript(@Req() req: RequestWithUser, @Param('id') id: string, @Body() dto: SaveScriptDto) {
    return this.projects.saveScript(req.user!.workspaceId, id, dto);
  }

  @Post(':id/audio')
  generateAudio(
    @Req() req: RequestWithUser,
    @Param('id') id: string,
    @Body() dto: GenerateAudioDto,
  ) {
    return this.projects.generateAudio(req.user!.workspaceId, id, dto?.voice);
  }

  @Post(':id/storyboard:generate')
  generateStoryboard(@Req() req: RequestWithUser, @Param('id') id: string) {
    return this.projects.generateStoryboard(req.user!.workspaceId, id);
  }

  @Patch(':id/shots/:shotId')
  updateShot(
    @Req() req: RequestWithUser,
    @Param('id') id: string,
    @Param('shotId') shotId: string,
    @Body() dto: UpdateShotDto,
  ) {
    return this.projects.updateShot(req.user!.workspaceId, id, shotId, dto);
  }

  @Post(':id/shots/:shotId/candidate')
  selectCandidate(
    @Req() req: RequestWithUser,
    @Param('id') id: string,
    @Param('shotId') shotId: string,
    @Body() dto: SelectCandidateDto,
  ) {
    return this.projects.selectCandidate(req.user!.workspaceId, id, shotId, dto);
  }

  /** 只保存某镜的 Skill 选择，不推进 stage、不影响其它镜头。 */
  @Post(':id/shots/:shotId/skill')
  setShotSkill(
    @Req() req: RequestWithUser,
    @Param('id') id: string,
    @Param('shotId') shotId: string,
    @Body() dto: SetShotSkillDto,
  ) {
    return this.projects.setShotSkill(req.user!.workspaceId, id, shotId, dto.skillCode, {
      inputs: dto.inputs,
      visualSpec: dto.visualSpec,
      reason: dto.reason,
    });
  }

  @Post(':id/shots/:shotId/confirm')
  confirmShot(
    @Req() req: RequestWithUser,
    @Param('id') id: string,
    @Param('shotId') shotId: string,
  ) {
    return this.projects.confirmShot(req.user!.workspaceId, id, shotId);
  }

  @Get(':id/preflight')
  preflight(@Req() req: RequestWithUser, @Param('id') id: string) {
    return this.projects.preflight(req.user!.workspaceId, id);
  }

  @Post(':id/render')
  render(@Req() req: RequestWithUser, @Param('id') id: string) {
    return this.projects.render(req.user!.workspaceId, id);
  }

  /**
   * 音色试听：固定扣 5 积分（试听价），直接合成一小段并返回音频字节。
   * 不落库、不入队；失败按平台故障处理（预占全额退回）。
   */
  @Post('tts:preview')
  async previewTts(@Req() req: RequestWithUser, @Body() dto: PreviewTtsDto) {
    const workspaceId = req.user!.workspaceId;
    // 试听不绑定任务，用一个临时任务承载预占；单价读管理后台积分规则。
    // 这里采用先建任务再预占的方式，保证账本完整
    const previewCost = await this.rules.operation('TTS_PREVIEW');
    const previewTask = await this.projects.createPreviewTask(workspaceId, dto.text);
    try {
      await this.credits.reserve({
        workspaceId,
        taskId: previewTask.id,
        amount: previewCost,
        reason: '音色试听预占',
      });
      const result = await this.tts.synthesize({
        text: dto.text,
        voice: dto.voice,
        responseFormat: 'mp3',
      });
      await this.credits.settle({ taskId: previewTask.id, actualAmount: previewCost, reason: '音色试听' });
      return {
        audioBase64: result.audio.toString('base64'),
        format: result.format,
        durationMs: result.estimatedDurationMs,
        voice: dto.voice,
      };
    } catch (error) {
      await this.credits.release(previewTask.id, '试听失败退款');
      throw error;
    }
  }

  @Get(':id/tasks')
  async tasks(@Req() req: RequestWithUser, @Param('id') id: string) {
    return this.projects.listTasks(req.user!.workspaceId, id);
  }

  @Get(':id/url')
  async signedUrl(
    @Req() req: RequestWithUser,
    @Param('id') id: string,
    @Query('kind') kind: 'audio' | 'output' = 'audio',
  ) {
    const result = await this.projects.signedUrl(req.user!.workspaceId, id, kind);
    if (!result.objectKey) {
      return { objectKey: null, url: null };
    }
    return {
      objectKey: result.objectKey,
      url: await this.storage.createDownloadUrl(result.objectKey),
      expiresIn: 900,
    };
  }
}
